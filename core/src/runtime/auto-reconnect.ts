export {};
/**
 * 掉线自动重连服务
 *
 * 背景：上游农场网关阶段性不回包时，账号会因「连续心跳超时 + 无入站数据」被判定断开。
 * 旧逻辑是直接停摆，等人工到管理面板重新扫码。
 * 这里补一条自愈链路：断开 -> 换取新的登录 Code -> 重启 Worker -> 自动连回。
 *
 * 取码按平台分流：
 *  - QQ：优先直连 NapCat OpenAuth 插件免扫码换码（插件只取码、不注销 QQ）；
 *    插件不可用时回退到 miniapp-auth 扫码流程（二维码推送到手机）。
 *  - 微信：优先复用缓存的登录票据换码；票据失效时回退到微信扫码（二维码同样推送）。
 *
 * 新架构（session-host）适配：
 *  游戏连接由独立的 session-host 容器托管，后端 Worker 只是业务进程。
 *  换码后必须让宿主关闭旧会话再开新会话，否则宿主里残留的旧连接会一直占位，
 *  导致 openSession 报「账号已有会话」。因此这里优先调用 restartWorker（内部会
 *  走 stopAccountWorker -> stopHostedAccount -> startWorker 的完整链路），
 *  并且在有 sessionId 存在时显式要求宿主丢弃旧会话。
 *
 * 注意：被踢下线（account_kicked）不在自动重连范围内，那属于账号侧风控，需要人工处理。
 */

const store = require('../models/store');
const { createLoginTask, queryLoginStatus, getMiniappCode } = require('../services/qq-login/service');
const { requestQqCodeViaNapCatPlugin } = require('../services/qq-login/napcat-plugin');
const { WxLoginService } = require('../services/wx-login/service');
const { getNativeWxLoginCode } = require('../services/wx-login/native-protocol');
const {
    pcmgrFromMap,
    pcmgrRenew,
    pcmgrFetchBuffer,
    pcmgrToMap,
} = require('../services/wx-login/pcmgr-client');
const { sendPushPlusImage } = require('../services/push');

const WX_TARGET_APP_ID = 'wx5306c5978fdb76e4';

// 可以用「换新 Code + 重连」自愈的断开原因。
const RETRYABLE_SOURCES = new Set([
    'heartbeat_timeout',
    'login_timeout',
    'login_init_failed',
    'login_send_failed',
    'game_scene_unknown',
]);
// 网关握手返回 400 说明旧 Code 已失效，同样属于「换个 Code 就能救」的场景。
// 握手失败的断开来源是 ws_error，正常断开是 ws_close，两者都要覆盖。
const INVALID_CODE_WS_CODE = 400;

const POLL_INTERVAL_MS = 3000;

interface AutoReconnectOptions {
    log: (tag: string, msg: string, extra?: any) => void;
    addAccountLog: (action: string, msg: string, accountId?: string, accountName?: string, extra?: any) => void;
    triggerOfflineReminder: (payload: any) => void;
    sendConfiguredPush?: (payload: any) => Promise<void> | void;
    /** 换到新 Code 后重启 Worker。新架构下由 runtime-engine 注入完整链路。 */
    restartWorker: (account: any) => void | Promise<void>;
    /** 彻底失败时停摆。 */
    stopWorker?: (accountId: string) => void | Promise<void>;
}

interface AccountLike {
    id: string;
    name: string;
    code: string;
    platform: string;
    loginBuffer?: string;
    [key: string]: any;
}

function sleep(ms: number): Promise<void> {
    return new Promise<void>(resolve => setTimeout(resolve, ms));
}

function createAutoReconnectService(options: AutoReconnectOptions) {
    const {
        log,
        addAccountLog,
        triggerOfflineReminder,
        sendConfiguredPush,
        restartWorker,
        stopWorker,
    } = options;

    /** 每个账号在当前这一轮掉线中的换码尝试次数。 */
    const attempts = new Map<string, number>();
    /** 正在处理中的账号，避免同一个账号并发重复取码。 */
    const inflight = new Set<string>();
    /** 分平台串行队列：NapCat / 微信登录都是单会话资源，必须排队取码。 */
    const queues = new Map<string, Promise<void>>();
    /**
     * 每个账号最近一次推送二维码的时间戳。
     * 账号反复掉线时，同一冷却窗口内只推一次，避免把手机刷成二维码墙。
     */
    const lastNotifyAt = new Map<string, number>();

    function getConfig(): any {
        if (store.getAutoReconnect) {
            try {
                return store.getAutoReconnect();
            } catch (e: any) {
                log('错误', `读取自动重连配置失败: ${e.message}`);
            }
        }
        return {
            enabled: true,
            maxAttempts: 3,
            scanTimeoutSec: 100,
            retryBackoffSec: 30,
            cacheLoginBuffer: true,
            notifyCooldownSec: 1800,
        };
    }

    function findAccount(accountId: string): AccountLike | null {
        try {
            const accounts = (store.getAccounts().accounts || []) as any[];
            return (accounts.find(a => String(a.id) === String(accountId)) || null) as AccountLike | null;
        } catch (e: any) {
            log('错误', `读取账号列表失败: ${e.message}`);
            return null;
        }
    }

    function platformOf(account: AccountLike): 'qq' | 'wx' {
        const platform = String(account.platform || '').trim().toLowerCase();
        if (platform === 'wx' || platform === 'wechat' || platform === 'weixin') return 'wx';
        return 'qq';
    }

    function isRetryableDisconnect(source: string, code: number): boolean {
        if (source === 'manual') return true;
        if (RETRYABLE_SOURCES.has(source)) return true;
        if ((source === 'ws_error' || source === 'ws_close') && Number(code) === INVALID_CODE_WS_CODE) return true;
        return false;
    }

    function withQueue<T>(key: string, task: () => Promise<T>): Promise<T> {
        const previous = queues.get(key) || Promise.resolve();
        const result = previous.then(() => task(), () => task());
        queues.set(key, result.then(() => undefined, () => undefined));
        return result;
    }

    /**
     * 把登录二维码推到手机，让用户扫一次即可，不必打开管理面板。
     *
     * 同一账号在冷却窗口（notifyCooldownSec）内只推一次。
     * 账号反复掉线时如果每次都推，手机会变成二维码刷屏，
     * 用户反复被要求扫码 —— 这正是要避免的体验。
     */
    async function pushQrCode(
        account: AccountLike,
        image: { dataUrl?: string; url?: string },
        text: string,
        cfg?: any,
    ): Promise<boolean> {
        const key = String(account.id || '');
        const cooldownMs = Math.max(60, Number(cfg?.notifyCooldownSec) || 1800) * 1000;
        const last = lastNotifyAt.get(key) || 0;
        const elapsed = Date.now() - last;
        if (last && elapsed < cooldownMs) {
            const remainSec = Math.ceil((cooldownMs - elapsed) / 1000);
            log('系统', `账号 ${account.name} 已在 ${Math.round(elapsed / 1000)} 秒内推送过登录二维码，本次跳过（冷却剩余 ${remainSec} 秒）`, {
                accountId: account.id,
                accountName: account.name,
            });
            return false;
        }
        lastNotifyAt.set(key, Date.now());

        const reminder = store.getOfflineReminder ? store.getOfflineReminder() : null;
        const channel = String(reminder?.channel || '').trim().toLowerCase();
        const token = String(reminder?.token || '').trim();

        if (channel === 'pushplus' && token) {
            const result = await sendPushPlusImage({
                token,
                title: `${String(reminder?.title || '账号掉线提醒').trim()} ${account.name}`,
                text,
                imageDataUrl: image.dataUrl,
                imageUrl: image.url,
                endpoint: String(reminder?.endpoint || '').trim() || undefined,
            });
            if (result.ok) {
                log('系统', `账号 ${account.name} 的登录二维码已推送到手机`, { accountId: account.id, accountName: account.name });
                return true;
            }
            log('错误', `账号 ${account.name} 登录二维码推送失败: ${result.msg}`, { accountId: account.id, accountName: account.name });
            return false;
        }

        log('错误', `账号 ${account.name} 当前推送渠道(${channel || '未配置'})不支持内联二维码，请到管理面板扫码登录`, {
            accountId: account.id,
            accountName: account.name,
        });
        if (typeof sendConfiguredPush === 'function') {
            await sendConfiguredPush({
                title: String(reminder?.title || '账号掉线提醒').trim(),
                content: `${text}\n（当前推送渠道不支持图片，请到管理面板扫码）`,
                accountId: account.id,
                accountName: account.name,
                logLabel: '登录二维码',
            });
        }
        return true;
    }

    /** QQ：优先直连 NapCat 插件免扫码换码，失败再回退扫码流程。 */
    async function acquireQqCode(account: AccountLike, cfg: any): Promise<string> {
        // 第一步：直连 NapCat OpenAuth 插件换码。
        // 插件只取码、不注销 QQ，因此 NapCat 保持登录态时可以无限次免扫码换码，
        // 这是「不再反复要求用户扫码」的关键路径。
        try {
            const code = await requestQqCodeViaNapCatPlugin();
            if (code) {
                log('系统', `账号 ${account.name} 通过 NapCat 插件免扫码换取新 Code`, {
                    accountId: account.id,
                    accountName: account.name,
                });
                return code;
            }
        }
        catch (error: any) {
            log('系统', `账号 ${account.name} 直连 NapCat 插件换码失败，将回退到扫码流程: ${error?.message || error}`, {
                accountId: account.id,
                accountName: account.name,
            });
        }

        // 第二步：回退到 miniapp-auth 的扫码流程（NapCat 未登录时的唯一办法）。
        const settings = store.getLoginSettings ? store.getLoginSettings() : null;
        if (!settings || !settings.qqQrLogin) {
            throw new Error('未开启 QQ 扫码登录，且 NapCat 未保持登录态，无法自动换取新 Code');
        }

        const task = await createLoginTask();
        if (task.status === 'confirmed') {
            log('系统', `账号 ${account.name} 的 NapCat 保持登录态，免扫码换取新 Code`, {
                accountId: account.id,
                accountName: account.name,
            });
            const result = await getMiniappCode(task.taskId);
            return result.code;
        }
        if (task.status !== 'waiting_scan' && task.status !== 'scanned') {
            throw new Error(`QQ 登录任务状态异常: ${task.status}`);
        }

        await pushQrCode(
            account,
            { dataUrl: task.qrImage },
            `账号 ${account.name} 已掉线，请用 QQ 扫描下方二维码重新登录（${Math.round(cfg.scanTimeoutSec)} 秒内有效）。若图片未显示，请到管理面板点「重新登录」扫码。`,
            cfg,
        );

        const deadline = Date.now() + cfg.scanTimeoutSec * 1000;
        let status = task.status;
        while (Date.now() < deadline) {
            await sleep(POLL_INTERVAL_MS);
            const current = await queryLoginStatus(task.taskId);
            status = current.status;
            if (status === 'confirmed') break;
            if (status === 'cancelled' || status === 'expired' || status === 'failed') {
                throw new Error(`QQ 扫码登录${status === 'expired' ? '已过期' : '失败'}`);
            }
        }
        if (status !== 'confirmed') {
            throw new Error('QQ 扫码超时未确认');
        }

        // 扫码确认后依然优先用插件取码，避免走 miniapp-auth 把 QQ 又注销掉。
        try {
            const code = await requestQqCodeViaNapCatPlugin();
            if (code) return code;
        }
        catch { /* 插件取码失败时回退到原有链路 */ }

        const result = await getMiniappCode(task.taskId);
        return result.code;
    }

    /** 微信：优先复用缓存的登录票据换码，票据失效再回退到扫码。 */
    async function acquireWxCode(account: AccountLike, cfg: any): Promise<string> {
        const cached = String(account.loginBuffer || '').trim();
        if (cached) {
            try {
                const code = await getNativeWxLoginCode(cached, WX_TARGET_APP_ID);
                if (code) {
                    log('系统', `账号 ${account.name} 使用缓存的微信登录票据免扫码换取新 Code`, {
                        accountId: account.id,
                        accountName: account.name,
                    });
                    return code;
                }
            } catch (error: any) {
                log('系统', `账号 ${account.name} 缓存的微信登录票据已失效: ${error?.message || error}`, {
                    accountId: account.id,
                    accountName: account.name,
                });
                // 电脑管家渠道：缓存 buffer 失效时，用持久化的凭据续期并重新取 buffer，
                // 全程免扫码。这是 PCMgr 相比应用宝的核心优势（凭据可续期）。
                if (String((account as any).channel || '').toLowerCase() === 'pcmgr' && (account as any).pcmgrCredentials) {
                    try {
                        let creds = pcmgrFromMap((account as any).pcmgrCredentials);
                        if (creds) {
                            try { creds = await pcmgrRenew(creds); } catch { /* 续期失败仍尝试用现有凭据取 buffer */ }
                            const freshBuffer = await pcmgrFetchBuffer(creds);
                            if (freshBuffer) {
                                const code = await getNativeWxLoginCode(freshBuffer, WX_TARGET_APP_ID);
                                if (code) {
                                    store.addOrUpdateAccount({ id: account.id, loginBuffer: freshBuffer, pcmgrCredentials: pcmgrToMap(creds) });
                                    log('系统', `账号 ${account.name} 电脑管家凭据续期成功，免扫码换取新 Code`, { accountId: account.id, accountName: account.name });
                                    return code;
                                }
                            }
                        }
                    } catch (renewErr: any) {
                        log('系统', `账号 ${account.name} 电脑管家凭据续期失败，回退扫码: ${renewErr?.message || renewErr}`, { accountId: account.id, accountName: account.name });
                    }
                }
            }
        }

        const service = new WxLoginService();
        // 重扫时复用账号已绑定的设备身份，避免新设备 guid 未登记导致 callback 403。
        // 电脑管家账号则复用 client_guid 并走 pcmgr 渠道。
        const wxChannel: 'appstore' | 'pcmgr' = String((account as any).channel || '').toLowerCase() === 'pcmgr' ? 'pcmgr' : 'appstore';
        const { session, qr } = await service.createQrSession(
            String(account.deviceGuid || ''),
            String(account.deviceQimei36 || ''),
            wxChannel,
        );
        try {
            // 微信二维码本体有 4 万多字节，base64 后超过 PushPlus 单条 2 万字符上限，
            // 所以优先推送微信官方的远程二维码地址（手机渲染时自己去取图）。
            const remoteQrUrl = `https://open.weixin.qq.com/connect/qrcode/${encodeURIComponent(session.uuid)}`;
            await pushQrCode(
                account,
                { dataUrl: `data:image/jpeg;base64,${qr.toString('base64')}`, url: remoteQrUrl },
                `账号 ${account.name} 已掉线，请用微信扫描下方二维码重新登录（${Math.round(cfg.scanTimeoutSec)} 秒内有效）。若图片未显示，请到管理面板点「重新登录」扫码。`,
                cfg,
            );

            const deadline = Date.now() + cfg.scanTimeoutSec * 1000;
            let status = 'waiting';
            while (Date.now() < deadline) {
                await sleep(POLL_INTERVAL_MS);
                status = await service.poll(session);
                if (status === 'authorized') break;
                if (status === 'cancelled' || status === 'expired') {
                    throw new Error(`微信扫码${status === 'expired' ? '已过期' : '被拒绝'}`);
                }
            }
            if (status !== 'authorized') {
                throw new Error('微信扫码超时未确认');
            }

            await service.confirm(session);
            const code = await service.issueCode(session, WX_TARGET_APP_ID);
            if (!code) {
                throw new Error('微信登录票据未返回授权 Code');
            }

            if (cfg.cacheLoginBuffer && session.loginBuffer) {
                try {
                    store.addOrUpdateAccount({
                        id: account.id,
                        loginBuffer: session.loginBuffer,
                        deviceGuid: session.deviceGuid,
                        deviceQimei36: session.deviceQimei36,
                    });
                    log('系统', `账号 ${account.name} 已缓存微信登录票据，后续掉线可免扫码重连`, {
                        accountId: account.id,
                        accountName: account.name,
                    });
                } catch (e: any) {
                    log('错误', `账号 ${account.name} 缓存微信登录票据失败: ${e.message}`);
                }
            }
            return code;
        }
        finally {
            service.destroy(session);
        }
    }

    async function acquireCode(account: AccountLike, cfg: any): Promise<string> {
        const platform = platformOf(account);
        return platform === 'wx'
            ? await acquireWxCode(account, cfg)
            : await acquireQqCode(account, cfg);
    }

    async function runReconnect(ctx: any): Promise<void> {
        const { accountId, accountName, source, code, cfg } = ctx;
        const platform = platformOf(ctx.account || { platform: 'qq' });

        for (let attempt = ctx.attempt; attempt <= cfg.maxAttempts; attempt += 1) {
            attempts.set(accountId, attempt);
            const account = findAccount(accountId) || ctx.account;
            try {
                log('系统', `账号 ${accountName || accountId} 掉线 (source=${source}, code=${code})，启动自动重连 (第 ${attempt}/${cfg.maxAttempts} 次)`, {
                    accountId,
                    accountName,
                    source,
                    disconnectCode: code,
                });
                addAccountLog(
                    'auto_reconnect_start',
                    `账号 ${accountName || accountId} 掉线，开始自动换码重连`,
                    accountId,
                    accountName,
                    { source, attempt },
                );

                const newCode = await withQueue(platform, () => acquireCode(account, cfg));
                if (!newCode) {
                    throw new Error('未获取到新的登录 Code');
                }

                // 持久化新 Code：容器重启后仍然有效
                store.addOrUpdateAccount({ id: accountId, code: newCode });

                log('系统', `账号 ${accountName || accountId} 已获取新登录 Code，正在自动重连`, {
                    accountId,
                    accountName,
                    source,
                });
                addAccountLog(
                    'auto_reconnect_code',
                    `账号 ${accountName || accountId} 已获取新登录 Code，正在自动重连`,
                    accountId,
                    accountName,
                    { source, attempt },
                );

                const latest = findAccount(accountId) || account;
                // 新架构下 restartWorker 会先关闭宿主里的旧会话，再用新 Code 开新会话。
                await restartWorker({ ...latest, code: newCode });
                return;
            }
            catch (error: any) {
                const reason = error?.message ? String(error.message) : String(error);
                log('错误', `账号 ${accountName || accountId} 自动重连失败: ${reason}`, {
                    accountId,
                    accountName,
                    attempt,
                });
                addAccountLog(
                    'auto_reconnect_failed',
                    `账号 ${accountName || accountId} 自动重连失败: ${reason}`,
                    accountId,
                    accountName,
                    { source, attempt, reason },
                );
                if (attempt >= cfg.maxAttempts) break;
                log('系统', `账号 ${accountName || accountId} 将在 ${cfg.retryBackoffSec} 秒后重试自动重连`, {
                    accountId,
                    accountName,
                });
                await sleep(cfg.retryBackoffSec * 1000);
            }
        }

        // 彻底失败：回落到老的「停摆 + 下线提醒」行为
        attempts.delete(accountId);
        log('错误', `账号 ${accountName || accountId} 自动重连彻底失败，已停止运行并通知用户`, {
            accountId,
            accountName,
            source,
        });
        addAccountLog(
            'auto_reconnect_giveup',
            `账号 ${accountName || accountId} 自动重连彻底失败，已停止运行`,
            accountId,
            accountName,
            { source },
        );
        // 刚刚已经推过二维码的话，说明用户已经知道账号掉线了，
        // 再补一条下线提醒只会造成重复打扰，所以这里跳过。
        const notifiedRecently = (lastNotifyAt.get(accountId) || 0) > 0
            && (Date.now() - (lastNotifyAt.get(accountId) || 0)) < Math.max(60, Number(cfg?.notifyCooldownSec) || 1800) * 1000;
        if (notifiedRecently) {
            log('系统', `账号 ${accountName || accountId} 刚推送过登录二维码，跳过重复的下线提醒`, {
                accountId,
                accountName,
            });
        }
        else {
            triggerOfflineReminder({
                accountId,
                accountName: accountName || accountId,
                reason: `auto_reconnect_failed:${source}:${code}`,
                offlineMs: 0,
            });
        }
        if (typeof stopWorker === 'function') {
            try { await stopWorker(accountId); } catch { /* 忽略停止异常 */ }
        }
    }

    /**
     * 账号连接恢复成功后调用：清空这一轮的换码计数，下一次掉线可以重新自愈。
     */
    function markConnected(accountId: string): void {
        const id = String(accountId || '').trim();
        if (!id) return;
        if (attempts.delete(id)) {
            log('系统', `账号 ${id} 已重新连上，自动重连计数已清零`, { accountId: id });
        }
    }

    /**
     * 接管一次掉线事件。返回 true 表示已由自动重连处理，调用方不要再执行停摆逻辑。
     */
    function handleTerminalDisconnect(payload: any): boolean {
        const accountId = String(payload?.accountId || '').trim();
        const accountName = String(payload?.accountName || '').trim();
        const source = String(payload?.source || 'ws_close');
        const code = Number(payload?.code) || 0;
        const phase = String(payload?.phase || 'unknown');
        const reason = String(payload?.reason || '');

        if (!accountId) return false;

        const cfg = getConfig();
        if (!cfg.enabled) return false;

        if (!isRetryableDisconnect(source, code)) {
            log('系统', `账号 ${accountName || accountId} 的断开原因 ${source} 不支持自动重连，保持停摆等待人工处理`, {
                accountId,
                accountName,
                source,
                disconnectCode: code,
            });
            return false;
        }

        if (inflight.has(accountId)) {
            log('系统', `账号 ${accountName || accountId} 已有自动重连任务在处理中，忽略重复断开事件`, {
                accountId,
                accountName,
            });
            return true;
        }

        const account = findAccount(accountId);
        if (!account) {
            log('系统', `账号 ${accountName || accountId} 不在账号列表中，跳过自动重连`, { accountId });
            return false;
        }

        const attempt = (attempts.get(accountId) || 0) + 1;
        if (attempt > cfg.maxAttempts && source !== 'manual') {
            attempts.delete(accountId);
            log('错误', `账号 ${accountName || accountId} 自动重连次数已达上限 (${cfg.maxAttempts})，停止重试`, {
                accountId,
                accountName,
            });
            return false;
        }
        // 手动触发时重置计数，让用户随时可以再拉一次
        const attemptNo = source === 'manual' ? 1 : attempt;

        inflight.add(accountId);
        void runReconnect({
            account,
            accountId,
            accountName,
            source,
            code,
            phase,
            reason,
            attempt: attemptNo,
            cfg,
        })
            .catch((e: any) => {
                log('错误', `账号 ${accountName || accountId} 自动重连异常: ${e?.message || e}`, { accountId });
            })
            .finally(() => {
                inflight.delete(accountId);
            });

        return true;
    }

    return { handleTerminalDisconnect, markConnected };
}

module.exports = { createAutoReconnectService };
