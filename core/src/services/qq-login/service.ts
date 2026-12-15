import type { LoginSettings } from '../../types/config';
export {};

const axios = require('axios').default;
const store = require('../../models/store');
const { requestQqCodeViaNapCatPlugin } = require('./napcat-plugin');

const QQ_MINIAPP_APP_ID = '1112386029';
const REQUEST_TIMEOUT_MS = 120_000;
/**
 * 取码请求的整体超时。
 *
 * 农场面板通常通过 Cloudflare 隧道对外暴露，而 Cloudflare 会在约 100 秒处
 * 掐断超长的代理请求，被掐断后浏览器侧只能看到传输层失败（"Network Error"）。
 * 因此取码链路必须整体收敛到 100 秒以内：
 *   插件直连 20s（失败即回退） + miniapp-auth 回退 55s ≈ 75s，留足余量。
 */
const CODE_REQUEST_TIMEOUT_MS = 55_000;
/**
 * 「切换 QQ」的超时。
 *
 * 切换要真注销 QQ（NapCat 内核 offLine）+ 重启 worker + 刷新二维码，
 * 实测 10~35 秒。留 45 秒余量，同时仍低于 CF 隧道约 100 秒的掐断线。
 */
const SWITCH_TIMEOUT_MS = 45_000;

export type QqLoginTaskStatus
    = 'waiting_scan'
    | 'scanned'
    | 'confirmed'
    | 'cancelled'
    | 'expired'
    | 'failed';

export interface QqLoginTask {
    taskId: string;
    status: QqLoginTaskStatus;
    qrImage: string;
    expiresAt: number;
}

export interface QqMiniappLoginResult {
    code: string;
    nickname?: string;
}

function loginSettings(): LoginSettings {
    const settings = store.getLoginSettings();
    if (!settings?.qqQrLogin)
        throw new Error('QQ扫码登录未开启');
    if (!settings.napCatEndpoint || !settings.napCatSignature)
        throw new Error('请先配置 NapCat 接口地址和接口签名');
    return settings;
}

function apiUrl(endpoint: string, path: string): string {
    return `${endpoint.replace(/\/+$/, '')}${path}`;
}

function napCatErrorMessage(data: any): string {
    const errorCode = String(data?.code || '').trim().toUpperCase();
    switch (errorCode) {
        case 'SIGNATURE_REQUIRED':
            return 'NapCat 接口签名缺失，请检查配置';
        case 'INVALID_SIGNATURE':
            return 'NapCat 接口签名无效，请检查配置';
        case 'WORKFLOW_BUSY':
            return '上一次 QQ 扫码登录还未结束，请稍候几秒后点击「刷新二维码」重试';
        case 'LOGIN_REQUIRED':
            return 'QQ 登录尚未确认，请先完成扫码确认';
        case 'LOGOUT_REQUIRED':
            return '上一位 QQ 登录尚未注销，请稍后重试';
        case 'TASK_EXPIRED':
            return 'QQ 登录任务已过期，请重新获取二维码';
        default:
            break;
    }
    // 没有已知错误码时，直接透传上游的可读信息，
    // 比笼统的「NapCat 接口返回失败」更容易定位问题。
    const upstream = String(data?.error || '').trim();
    if (upstream && !/^request failed$/i.test(upstream))
        return upstream;
    return `NapCat 接口返回失败${errorCode ? `（${errorCode}）` : ''}`;
}

function normalizeTask(raw: any): QqLoginTask {
    const task = (raw?.task && typeof raw.task === 'object') ? raw.task : {};
    const taskId = String(task.id || '').trim();
    const status = String(task.status || '').trim() as QqLoginTaskStatus;
    const qrImage = String(task.qrImage || '').trim();
    const expiresAt = Number(task.expiresAt);
    if (!taskId)
        throw new Error('NapCat 返回的登录任务无效');
    // NapCat 已登录时后端会返回 status='confirmed' 且没有二维码（走免扫码换码），
    // 这是完全合法的状态，不能当成错误抛出去 —— 否则前端拿不到 taskId，
    // miniapp-auth 的全局工作流锁会被一直占着。
    if (!qrImage && status !== 'confirmed')
        throw new Error('NapCat 未返回登录二维码');
    return {
        taskId,
        status,
        qrImage,
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0,
    };
}

async function requestNapCat(path: string, body: Record<string, unknown>, requireOk = true, timeoutMs = REQUEST_TIMEOUT_MS): Promise<any> {
    const settings = loginSettings();
    let response;
    try {
        response = await axios.post(apiUrl(settings.napCatEndpoint, path), body, {
            timeout: timeoutMs,
            validateStatus: status => status === 200,
            headers: {
                'Content-Type': 'application/json',
                'X-API-Signature': settings.napCatSignature,
            },
        });
    }
    catch (error: any) {
        if (error?.code === 'ECONNABORTED' || error?.message?.includes('timeout'))
            throw new Error('NapCat 接口请求超时，请检查服务状态');
        throw new Error('无法连接 NapCat 接口，请检查地址和服务状态');
    }

    const data = response?.data;
    if (requireOk && (!data || typeof data !== 'object' || data.ok !== true)) {
        throw new Error(napCatErrorMessage(data));
    }
    return data;
}

async function createLoginTask(): Promise<QqLoginTask> {
    return normalizeTask(await requestNapCat('/api/qq/login/qrcode', {}));
}

async function queryLoginStatus(taskId: string): Promise<QqLoginTask> {
    const id = String(taskId || '').trim();
    if (!id)
        throw new Error('登录任务 ID 不能为空');
    return normalizeTask(await requestNapCat('/api/qq/login/status', {
        taskId: id,
        refresh: false,
    }));
}

/**
 * 取小程序授权 Code。
 *
 * 优先直连 NapCat OpenAuth 插件：插件只取码、不注销 QQ。
 * 走这条路径时 NapCat 的 QQ 会一直保持登录，掉线后可以无限次免扫码换码，
 * 这正是「别老让我登录了」要解决的核心问题。
 *
 * 插件不可用（NapCat 未登录 / 路由未挂载 / 令牌不对）时回退到 miniapp-auth，
 * 并且带上 keepLogin=true，让 miniapp-auth 取码后同样不注销 QQ。
 */
async function getMiniappCode(taskId: string, options: { preferPlugin?: boolean } = {}): Promise<QqMiniappLoginResult> {
    const id = String(taskId || '').trim();
    if (!id)
        throw new Error('登录任务 ID 不能为空');

    if (options.preferPlugin !== false) {
        try {
            const pluginCode = await requestQqCodeViaNapCatPlugin(QQ_MINIAPP_APP_ID);
            if (pluginCode) {
                // 插件直连完全绕过了 miniapp-auth，它那边的全局工作流锁不会自动释放。
                // 必须显式释放，否则锁会一直占着（最长到任务 TTL），
                // 用户下一次点「刷新二维码」就会收到 WORKFLOW_BUSY。
                await releaseLoginTaskQuietly(id);
                return { code: pluginCode };
            }
        }
        catch (error: any) {
            // 插件不可用不是致命错误，继续走 miniapp-auth 的扫码链路。
            console.log(`[qq-login] NapCat 插件直连取码失败，回退到 miniapp-auth: ${error?.message || error}`);
        }
    }

    const data = await requestNapCat('/api/qq/miniapp/code', {
        taskId: id,
        appId: QQ_MINIAPP_APP_ID,
        // 取码但不注销 QQ：保住 NapCat 登录基线，后续可以免扫码换码。
        keepLogin: true,
    }, true, CODE_REQUEST_TIMEOUT_MS);
    const code = String(data?.code || '').trim();
    if (!code)
        throw new Error('NapCat 未返回小程序授权 Code');
    const nickname = typeof data?.nickname === 'string' ? data.nickname.trim() : '';
    return nickname ? { code, nickname } : { code };
}

/**
 * 尽力释放 miniapp-auth 侧的登录任务与工作流锁，失败不抛错。
 *
 * 只在「取码已经成功」之后调用 —— 此时 QQ 登录基线必须保住，
 * 所以绝不能走 /api/qq/logout（那会真的注销 QQ 并重启 NapCat worker）。
 */
async function releaseLoginTaskQuietly(taskId: string): Promise<void> {
    const id = String(taskId || '').trim();
    if (!id)
        return;
    try {
        await requestNapCat('/api/qq/login/release', { taskId: id }, false, 20_000);
    }
    catch (error: any) {
        console.log(`[qq-login] 释放登录任务失败（忽略）: ${error?.message || error}`);
    }
}

/**
 * 释放登录任务。
 *
 * 这里刻意走「释放」而不是「注销 QQ」。
 *
 * 旧实现调用 /api/qq/logout，会真的注销 QQ 并重启 NapCat worker（实测 6~35 秒不可用）。
 * 于是形成一条恶性链路：
 *   用户切标签页/关弹窗 → 触发注销 → worker 重启中
 *   → 用户再次点「QQ扫码登录」→ 二维码接口被迫走自愈慢路径（40 秒以上）
 *   → 前端 axios 默认 10 秒超时 → 浏览器看到英文 "Network Error"。
 *
 * 现在只释放任务与全局工作流锁，不动 QQ 登录基线，worker 也不用重启。
 */
async function cancelLoginTask(taskId: string): Promise<void> {
    const id = String(taskId || '').trim();
    if (!id)
        throw new Error('登录任务 ID 不能为空');
    const released = await requestNapCat('/api/qq/login/release', {
        taskId: id,
    }, false, 20_000);
    if (released?.ok === false) {
        // 老版本 miniapp-auth 没有 release 接口，回退到注销接口。
        await requestNapCat('/api/qq/logout', {
            taskId: id,
        }, false, 20_000);
    }
}

/**
 * 查询 NapCat 里当前已登录的 QQ。
 *
 * 前端要用它告诉用户「现在用的是哪个 QQ」。
 * 免扫码换码时界面根本没有二维码，如果不说清楚当前 QQ，
 * 用户会以为「扫码没反应 / 怎么直接就授权完成了」。
 */
async function currentLoginQQ(): Promise<{ loggedIn: boolean, nickname: string, uin: string }> {
    const data = await requestNapCat('/api/qq/login/current', {}, true, 15_000);
    return {
        loggedIn: data?.loggedIn === true,
        nickname: String(data?.nickname || '').trim(),
        uin: String(data?.uin || '').trim(),
    };
}

/**
 * 切换 QQ：注销 NapCat 里当前已登录的 QQ，并拿回一张新的二维码。
 *
 * 背景：NapCat 容器同一时刻只能登录一个 QQ。
 * 「免扫码换码」会把 QQ 一直留在登录态，于是用户想换另一个 QQ 时
 * 界面上没有任何入口 —— 只能看到「登录授权已完成」，不知道该怎么办。
 *
 * 耗时：注销 + worker 重启 + 刷新二维码，实测 10~35 秒，
 * 所以调用方要给足超时，否则浏览器侧表现为 "Network Error"。
 */
async function switchLoginQQ(): Promise<QqLoginTask> {
    let lastError: any = null;
    // 切换要注销 QQ + 重启 NapCat worker，那几秒里 WebUI 接口会短暂不可用，
    // 偶发返回「fetch failed」。重试两次基本都能拿到码。
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            // requestNapCat 返回的是完整响应体 { ok, task: {...} }，
            // 而 normalizeTask 自己就会取 .task —— 这里不要再解一层，
            // 否则 task 变成 {}，报「NapCat 返回的登录任务无效」。
            const data = await requestNapCat('/api/qq/login/switch', {}, true, SWITCH_TIMEOUT_MS);
            return normalizeTask(data);
        }
        catch (error: any) {
            lastError = error;
            console.log(`[qq-login] 获取新二维码失败（第 ${attempt + 1} 次）: ${error?.message || error}`);
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
    throw lastError || new Error('获取新的登录二维码失败，请重试');
}

export {
    cancelLoginTask,
    createLoginTask,
    currentLoginQQ,
    getMiniappCode,
    QQ_MINIAPP_APP_ID,
    queryLoginStatus,
    switchLoginQQ,
};
