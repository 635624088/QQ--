export {};
/**
 * NapCat OpenAuth 插件直连取码
 *
 * 背景：
 * 原来农场取 QQ 小程序 Code 的链路是
 *   农场 -> miniapp-auth(8787) -> bridge(9010) -> NapCat 插件(6099)
 * 但 miniapp-auth 的 server.js 在拿到 Code 之后会调用 finalizeMiniappTask ->
 * requestNapcatLogout，把 NapCat 上的 QQ 注销掉。于是每掉一次线，NapCat 都处于
 * 「未登录」状态，下次只能重新扫码 —— 这正是「别老让我登录了」的根源。
 *
 * 而 NapCat 的 OpenAuth 插件本身只做「取码」，并不注销 QQ（注销是独立的 /logout 端点）。
 * 所以这里让农场直接对接插件：
 *   农场 -> NapCat 插件(6099) POST /plugin/qq-miniapp-openauth/api/miniapp
 * 只要 NapCat 保持登录态，就能无限次免扫码换取新 Code。
 *
 * 插件不可用（NapCat 未登录 / 路由未挂载）时抛错，由调用方回退到扫码流程。
 */

const axios = require('axios').default;

const store = require('../../models/store');

/** 农场小程序 AppId，与 miniapp-auth 侧保持一致。 */
const QQ_MINIAPP_APP_ID = '1112386029';

/**
 * 插件请求超时（毫秒）。
 *
 * 插件正常时 1 秒内就能返回 Code（实测 0.68s）；
 * 但 QQ 未登录 / 内核未就绪时，插件会一直挂着直到内核给出结论。
 * 这里压到 20 秒：超时即视为「插件不可用」，立刻回退到扫码链路，
 * 避免整个取码请求被插件拖到 90 秒，撞上 Cloudflare 隧道 100 秒的掐断线
 * （被掐断后浏览器侧只能看到 "Network Error"）。
 */
const REQUEST_TIMEOUT_MS = 20_000;

/**
 * 插件地址与令牌。优先读环境变量（部署时注入），
 * 其次读全局配置里登录设置的自定义字段，最后用内网默认值兜底。
 */
function pluginEndpoint(): string {
    const fromEnv = String(process.env.NAPCAT_OPEN_AUTH_PLUGIN_URL || '').trim();
    if (fromEnv) return fromEnv.replace(/\/+$/, '');

    const settings = (store.getLoginSettings && store.getLoginSettings()) || ({} as any);
    const fromStore = String(settings.napCatPluginEndpoint || '').trim();
    if (fromStore) return fromStore.replace(/\/+$/, '');

    // 内网默认：农场容器通过宿主网桥访问 NapCat WebUI 端口。
    return 'http://172.17.0.1:6099/plugin/qq-miniapp-openauth/api';
}

function pluginToken(): string {
    const fromEnv = String(process.env.NAPCAT_OPEN_AUTH_PLUGIN_TOKEN || '').trim();
    if (fromEnv) return fromEnv;

    const settings = (store.getLoginSettings && store.getLoginSettings()) || ({} as any);
    return String(settings.napCatPluginToken || '').trim();
}

/** 构造插件请求头。插件的 config.json 里配了 token 时必须带 Bearer。 */
function buildHeaders(token: string): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
}

/**
 * 从插件响应里提取授权 Code。
 *
 * 插件的 /miniapp 端点会依次尝试 checkSessionForMiniApp / loginWithAppId /
 * getOpenCodeWithAppId / getOpenAuth，成功的那个操作会把结果放在 result 字段里，
 * 顶层同时也会给出 code。这里兼容多层结构，避免因为 QQNT 返回形态变化而取不到码。
 */
function extractCode(payload: any): string {
    if (!payload || typeof payload !== 'object') return '';

    const direct = String(payload.code || payload.authorizationCode || payload.authorization_code || '').trim();
    if (direct) return direct;

    const nested = payload.result ?? payload.data ?? payload;
    if (typeof nested === 'string') return nested.trim();
    if (!nested || typeof nested !== 'object') return '';

    const fromNested = String(
        nested.code || nested.authorizationCode || nested.authorization_code ||
        nested.openCode || nested.authCode || nested.auth_code ||
        nested.openAuthCode || nested.accessToken || nested.token || ''
    ).trim();
    if (fromNested) return fromNested;

    for (const key of ['result', 'data', 'value']) {
        const deeper = extractCode(nested[key]);
        if (deeper) return deeper;
    }
    return '';
}

/** 把插件返回的错误整理成可读信息。 */
function describeError(payload: any, status: number): string {
    const message = String(payload?.error || payload?.message || payload?.msg || '').trim();
    if (message) return message;
    if (status === 503) return 'NapCat 当前未登录 QQ 或内核未就绪，无法换取授权 Code';
    return `NapCat OpenAuth 插件返回 HTTP ${status}`;
}

/**
 * 直连 NapCat OpenAuth 插件换取小程序授权 Code。
 *
 * 成功返回 Code；失败抛错（调用方据此回退到扫码流程）。
 * 注意：本函数不会、也不应触发 QQ 注销。
 */
export async function requestQqCodeViaNapCatPlugin(appId: string = QQ_MINIAPP_APP_ID): Promise<string> {
    const endpoint = `${pluginEndpoint()}/miniapp`;
    const token = pluginToken();

    let response: any;
    try {
        response = await axios.post(endpoint, { appId, interactive: true }, {
            timeout: REQUEST_TIMEOUT_MS,
            validateStatus: () => true,
            headers: buildHeaders(token),
        });
    }
    catch (error: any) {
        const reason = error?.code === 'ECONNABORTED'
            ? `请求超时（${Math.round(REQUEST_TIMEOUT_MS / 1000)} 秒）`
            : String(error?.message || error || 'unknown error');
        throw new Error(`无法连接 NapCat OpenAuth 插件（${endpoint}）：${reason}`);
    }

    // 令牌不匹配时（插件配置的 token 与农场不一致）再去掉令牌重试一次，
    // 避免因为配置漂移就彻底失去免扫码换码能力。
    if (Number(response?.status) === 401 && token) {
        try {
            response = await axios.post(endpoint, { appId, interactive: true }, {
                timeout: REQUEST_TIMEOUT_MS,
                validateStatus: () => true,
                headers: buildHeaders(''),
            });
        }
        catch {
            // 保留上一次响应，走下面的错误处理。
        }
    }

    const status = Number(response?.status) || 0;
    const payload = (response?.data && typeof response.data === 'object') ? response.data : {};
    const ok = status >= 200 && status < 300 && payload.ok !== false;

    if (!ok) {
        throw new Error(describeError(payload, status));
    }

    const code = extractCode(payload);
    if (!code) {
        const attempts = Array.isArray(payload.attempts)
            ? payload.attempts.map((a: any) => `${a.operation}:${a.error || 'no code'}`).join('; ')
            : '';
        throw new Error(`NapCat OpenAuth 插件未返回授权 Code${attempts ? `（${attempts}）` : ''}`);
    }
    return code;
}

/**
 * 探测 NapCat 是否处于「已登录 QQ」状态。
 * 插件 /status 端点在 QQ 未登录时会返回 503 或 ready=false。
 */
export async function isNapCatLoggedIn(): Promise<boolean> {
    try {
        const headers: Record<string, string> = {};
        const token = pluginToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const response = await axios.get(`${pluginEndpoint()}/status`, {
            timeout: 10_000,
            validateStatus: () => true,
            headers,
        });
        const status = Number(response?.status) || 0;
        const payload = (response?.data && typeof response.data === 'object') ? response.data : {};
        if (status < 200 || status >= 300) return false;
        if (payload.ready === false) return false;
        return true;
    }
    catch {
        return false;
    }
}

export { QQ_MINIAPP_APP_ID, pluginEndpoint, pluginToken };
