import crypto from 'node:crypto';
import WebSocket from 'ws';

/**
 * 应用宝（appstore）渠道的独立设备身份。
 *
 * 移植自 YYB-Go-Enhanced v0.3.22（internal/qr/appstore_device.go）：
 * 应用宝的微信 callback 会校验「设备 guid 是否已登记」，未登记时直接
 * 403 RC_NO_AUTH_ERR。扫码前必须先连 subscribe 通道把 guid 登记一次，
 * 并把该 guid 作为 OAuth 的 state、callback 的 guid Cookie 一起带上。
 */

const SUBSCRIBE_URL = 'wss://yybadaccessuse.3g.qq.com/pcyyb/subscribe';
const REGISTER_TIMEOUT_MS = 15_000;
const REGISTER_RETRIES = 2;
const RETRY_DELAY_MS = 300;

/** 官方 CefView 客户端 UA —— callback 会校验它，Mozilla/5.0 必被拒。 */
export const APPSTORE_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0 CefView/1.0 (Windows; en-us) YYBAppClient/5.10.7600.6722 Safari/537.36';
export const APPSTORE_REFERER = 'https://open.weixin.qq.com/';

export interface AppstoreDevice {
    guid: string;
    qimei36: string;
}

/** UUIDv4 风格的 32 位十六进制设备 GUID。 */
export function newAppstoreGuid(): string {
    const b = crypto.randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return b.toString('hex');
}

/** 36 位十六进制 qimei36。 */
export function newQimei36(): string {
    return crypto.randomBytes(18).toString('hex');
}

export function normalizeGuid(raw: string): string {
    const s = String(raw || '').trim().toLowerCase().replace(/-/g, '');
    if (!/^[0-9a-f]{32}$/.test(s)) throw new Error('设备 guid 格式无效（应为 32 位十六进制）');
    return s;
}

export function normalizeQimei36(raw: string): string {
    const s = String(raw || '').trim().toLowerCase();
    return /^[0-9a-f]{36}$/.test(s) ? s : '';
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 发一帧 {"guid","type":2} 到 subscribe 通道。与 YYB 一致：帧写出即算登记成功，不等回包。 */
function pingOnce(guid: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
        let ws: WebSocket;
        try {
            ws = new WebSocket(SUBSCRIBE_URL, {
                headers: { 'User-Agent': APPSTORE_USER_AGENT },
                handshakeTimeout: timeoutMs,
            });
        } catch (e) {
            reject(e);
            return;
        }

        let settled = false;
        let timer: NodeJS.Timeout;
        const finish = (err?: Error): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { ws.terminate(); } catch { /* ignore */ }
            if (err) reject(err); else resolve();
        };
        timer = setTimeout(() => finish(new Error('设备登记超时')), timeoutMs);

        ws.on('open', () => {
            ws.send(JSON.stringify({ guid, type: 2 }), (err?: Error) => finish(err));
        });
        ws.on('error', (err: Error) => finish(err));
    });
}

async function registerWithRetry(guid: string, timeoutMs = REGISTER_TIMEOUT_MS): Promise<void> {
    let lastErr: Error | undefined;
    for (let attempt = 0; attempt < REGISTER_RETRIES; attempt++) {
        try {
            await pingOnce(guid, timeoutMs);
            return;
        } catch (e) {
            lastErr = e as Error;
            if (attempt === 0) await sleep(RETRY_DELAY_MS);
        }
    }
    throw new Error(`登记应用宝设备 guid 失败: ${lastErr?.message || 'unknown'}`);
}

/**
 * 为当前会话分配或复用已登记的设备 guid。
 * - 传入 boundGuid：校验后复用，必要时补发心跳登记（账号重扫场景）；
 * - 未传入：生成新 UUIDv4 并登记（首次扫码场景）。
 */
export async function resolveAppstoreDevice(
    boundGuid = '',
    boundQimei = '',
    ensureRegistered = true,
): Promise<AppstoreDevice> {
    const trimmed = String(boundGuid || '').trim();
    if (trimmed) {
        const guid = normalizeGuid(trimmed);
        const qimei36 = normalizeQimei36(boundQimei) || newQimei36();
        if (ensureRegistered) await registerWithRetry(guid);
        return { guid, qimei36 };
    }
    const guid = newAppstoreGuid();
    await registerWithRetry(guid);
    return { guid, qimei36: newQimei36() };
}

/** 离线/测试用：只生成不登记。 */
export function mintAppstoreDeviceOffline(boundGuid = '', boundQimei = ''): AppstoreDevice {
    const guid = boundGuid ? normalizeGuid(boundGuid) : newAppstoreGuid();
    const qimei36 = normalizeQimei36(boundQimei) || newQimei36();
    return { guid, qimei36 };
}
