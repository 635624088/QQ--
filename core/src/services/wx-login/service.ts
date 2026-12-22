import crypto from 'node:crypto';
import { getNativeWxLoginCode } from './native-protocol';
import {
    APPSTORE_REFERER,
    APPSTORE_USER_AGENT,
    resolveAppstoreDevice,
} from './appstore-device';
import {
    PCMGR_HOST_APP_ID,
    newPcmgrGuid,
    pcmgrExchangeCode,
    pcmgrFetchBuffer,
    type PcmgrCredentials,
} from './pcmgr-client';

export type WxLoginChannel = 'appstore' | 'pcmgr';

const QR_CONNECT_URL = 'https://open.weixin.qq.com/connect/qrconnect';
const QR_IMAGE_BASE = 'https://open.weixin.qq.com/connect/qrcode/';
const QR_POLL_URL = 'https://long.open.weixin.qq.com/connect/l/qrconnect';
const CALLBACK_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_oauth';
const PCMGR_REDIRECT_URI = 'https://security.guanjia.qq.com/login';
const LOGIN_BUFFER_URL = 'https://yybadaccess.3g.qq.com/pc_yyb_auth/pcyyb_get_wx_login_buffer_auth';
const USER_INFO_URL = 'https://yybadaccess.3g.qq.com/pc_yyb/pcyyb_get_user_info';
const OAUTH_APP_ID = 'wxd44977328b36e647';
const USER_AGENT = 'Mozilla/5.0';
const LOGIN_BUFFER_ACCESS_KEY = 'wgrdg373hy26ww2';
// 对齐 YYB-Go-Enhanced qr.go oauthURLFor("pcmgr")：PCMgr 渠道 qrconnect 使用默认 Mozilla/5.0。
// 曾使用自定义 QQPCMgr/18.2 UA，扫码换来的 loginkey 在 cmd 20138 被服务端判 code=1。
const PCMGR_USER_AGENT = 'Mozilla/5.0';

export type ScanStatus = 'waiting' | 'scanned' | 'authorized' | 'cancelled' | 'expired';

/**
 * 按域名隔离的 Cookie 罐。
 *
 * 不能用单个 Map 存所有 Cookie：微信 OAuth 会跨三个域
 * （open.weixin.qq.com / long.open.weixin.qq.com / yybadaccess.3g.qq.com），
 * 同一个 Map 会把 A 域的 Cookie 发给 B 域，既可能被服务端拒绝，
 * 也会污染下面 requiredCookie() 的读取结果。Go 参考实现
 * （yyb_go_pure/internal/qr/qr.go）用的是标准库 cookiejar，天然按域隔离。
 */
export class CookieJar {
    private readonly byHost = new Map<string, Map<string, string>>();

    private hostOf(url: string): string {
        try {
            return new URL(url).host.toLowerCase();
        } catch {
            return '';
        }
    }

    /** 按域查找；OAuth 回调可能把票据下在任意中间域上，需跨域兜底查找。 */
    find(name: string): string | undefined {
        for (const bucket of this.byHost.values()) {
            const value = bucket.get(name);
            if (value) return value;
        }
        return undefined;
    }

    /** 读取某个域下已存的 Cookie（不含 path/domain 过滤，够用）。 */
    get(host: string, name: string): string | undefined {
        return this.byHost.get(host.toLowerCase())?.get(name);
    }

    set(url: string, name: string, value: string): void {
        const host = this.hostOf(url);
        if (!host || !name) return;
        let bucket = this.byHost.get(host);
        if (!bucket) {
            bucket = new Map<string, string>();
            this.byHost.set(host, bucket);
        }
        bucket.set(name, value);
    }

    /** 按域拼出 Cookie 请求头。 */
    header(url: string): string {
        const host = this.hostOf(url);
        const bucket = this.byHost.get(host);
        if (!bucket || bucket.size === 0) return '';
        return Array.from(bucket, ([name, value]) => `${name}=${value}`).join('; ');
    }

    /** 该域下是否有任何 Cookie。 */
    has(url: string): boolean {
        return this.header(url) !== '';
    }

    clear(): void {
        this.byHost.clear();
    }

    /** 调试用：导出所有域的 Cookie。 */
    dump(): Record<string, Record<string, string>> {
        const out: Record<string, Record<string, string>> = {};
        for (const [host, bucket] of this.byHost) out[host] = Object.fromEntries(bucket);
        return out;
    }
}

export interface WxLoginSession {
    cookies: CookieJar;
    uuid: string;
    oauthCode?: string;
    openid?: string;
    nickname?: string;
    loginBuffer?: string;
    /** 微信下发的刷新票据；Go 参考实现会带上它请求 login_buffer。 */
    refreshToken?: string;
    /** 应用宝渠道的独立设备身份：callback 会校验 guid 是否已登记。 */
    deviceGuid?: string;
    deviceQimei36?: string;
    /** 扫码渠道：appstore（应用宝）/ pcmgr（腾讯电脑管家）。默认 appstore。 */
    channel?: WxLoginChannel;
    /** PCMgr 渠道凭据（code 换得），后续取 buffer / 续期复用。 */
    pcmgrCredentials?: PcmgrCredentials;
}

interface HttpResult {
    status: number;
    body: Buffer;
    headers: Headers;
}

function cookieHeader(cookies: CookieJar, url: string): string {
    return cookies.header(url);
}

function storeCookies(cookies: CookieJar, url: string, headers: Headers): void {
    const headerValue = headers.get('set-cookie');
    const values = typeof (headers as any).getSetCookie === 'function'
        ? (headers as any).getSetCookie()
        : headerValue ? [headerValue] : [];
    for (const value of values) {
        const pair = value.split(';', 1)[0].trim();
        const separator = pair.indexOf('=');
        if (separator > 0) cookies.set(url, pair.slice(0, separator), pair.slice(separator + 1));
    }
}

async function request(url: string, cookies: CookieJar, init: RequestInit = {}, timeout = 35_000): Promise<HttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        let currentUrl = url;
        let method = init.method || 'GET';
        let body = init.body;
        for (let redirects = 0; redirects <= 5; redirects++) {
            const headers = new Headers(init.headers);
            // 显式 UA 优先：应用宝 callback / qrconnect 必须用官方 CefView UA，
            // 用默认 Mozilla/5.0 会被判为无效设备 → 403 RC_NO_AUTH_ERR。
            if (!headers.has('User-Agent')) headers.set('User-Agent', USER_AGENT);
            // 显式 Cookie 优先：login_buffer 请求要跨域带上 openid/accesstoken/refreshtoken，
            // 不能只依赖当前域的 jar（Go 参考实现也是显式拼 Cookie 头）。
            if (!headers.has('Cookie')) {
                const cookie = cookieHeader(cookies, currentUrl);
                if (cookie) headers.set('Cookie', cookie);
            }
            const response = await fetch(currentUrl, { ...init, method, body, headers, redirect: 'manual', signal: controller.signal });
            storeCookies(cookies, currentUrl, response.headers);
            const location = response.headers.get('location');
            if (response.status < 300 || response.status >= 400 || !location) {
                return { status: response.status, body: Buffer.from(await response.arrayBuffer()), headers: response.headers };
            }
            currentUrl = new URL(location, currentUrl).toString();
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                method = 'GET';
                body = undefined;
            }
        }
        throw new Error('Too many redirects while contacting WeChat');
    } finally {
        clearTimeout(timer);
    }
}

function requiredCookie(cookies: CookieJar, name: string): string {
    // OAuth 回调可能把 openid/accesstoken 下在 yybadaccess.3g.qq.com 或其中间重定向域，
    // 所以按域找不到时要跨域兜底（Go 参考实现也是同时查 callback URL 和 host URL）。
    const value = cookies.find(name);
    if (!value) throw new Error(`WeChat OAuth callback did not provide ${name}`);
    return value;
}

/**
 * Keep the OAuth callback parser as a fallback. The authoritative profile is
 * fetched from pcyyb_get_user_info after the login buffer is issued.
 */
function extractNickname(body: Buffer): string | undefined {
    let callbackData: unknown;
    try {
        callbackData = JSON.parse(body.toString('utf8'));
    } catch {
        return undefined;
    }

    if (!callbackData || typeof callbackData !== 'object') return undefined;
    let userInfo = (callbackData as Record<string, unknown>).user_info;
    if (typeof userInfo === 'string') {
        try {
            userInfo = JSON.parse(userInfo);
        } catch {
            return undefined;
        }
    }
    if (!userInfo || typeof userInfo !== 'object') return undefined;

    const info = userInfo as Record<string, unknown>;
    for (const key of ['nickname', 'nick_name', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
}

function extractUserInfoNickname(data: unknown): string | undefined {
    if (!data || typeof data !== 'object') return undefined;
    const info = data as Record<string, unknown>;
    for (const key of ['nick_name', 'nickname', 'nickName']) {
        const value = info[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }

    // Some responses wrap the profile in user_info; the Go endpoint normally
    // returns nick_name at the top level, but accepting both keeps parsing
    // compatible with deployed response variants.
    let nested = info.user_info;
    if (typeof nested === 'string') {
        try {
            nested = JSON.parse(nested);
        } catch {
            nested = undefined;
        }
    }
    return extractUserInfoNickname(nested);
}

async function fetchUserInfo(
    cookies: CookieJar,
    openid: string,
    accessToken: string,
    deviceGuid = '',
): Promise<unknown> {
    const timestamp = String(Date.now());
    const nonce = String(crypto.randomInt(0, 10000));
    const requestId = String(crypto.randomInt(1000, 10000));
    const signature = crypto.createHash('md5').update(`${timestamp}${nonce}`).digest('hex');
    const response = await request(USER_INFO_URL, cookies, {
        headers: {
            'Ual-Access-Access-Token': accessToken,
            'Ual-Access-Login-Type': '2',
            'Ual-Access-Openid': openid,
            'Ual-Access-Businessid': 'pc_yyb',
            'Ual-Access-Guid': deviceGuid || 'web',
            'Ual-Access-Nonce': nonce,
            'Ual-Access-Requestid': requestId,
            'Ual-Access-Signature': signature,
            'Ual-Access-Timestamp': timestamp,
        },
    });
    if (response.status < 200 || response.status >= 300) {
        throw new Error(`Unable to obtain WeChat user info (HTTP ${response.status})`);
    }
    return JSON.parse(response.body.toString('utf8'));
}

export class WxLoginService {
    /**
     * 创建扫码会话。
     * @param boundGuid 账号已绑定的设备 guid（应用宝 qimei/电脑管家 client_guid），重扫时复用
     * @param boundQimei 账号已绑定的 qimei36（仅应用宝）
     * @param channel 扫码渠道：appstore（默认）/ pcmgr（腾讯电脑管家）
     */
    async createQrSession(boundGuid = '', boundQimei = '', channel: WxLoginChannel = 'appstore'): Promise<{ session: WxLoginSession; qr: Buffer }> {
        const cookies = new CookieJar();
        if (channel === 'pcmgr') {
            // 电脑管家渠道：appid / redirect / state 均不同；设备 guid 是 32 位 hex，
            // 无需应用宝的 WebSocket 登记。重扫时复用账号已绑定的 client_guid。
            const guid = /^[0-9a-f]{32}$/.test(String(boundGuid || '')) ? String(boundGuid) : newPcmgrGuid();
            const params = new URLSearchParams({
                appid: PCMGR_HOST_APP_ID,
                redirect_uri: PCMGR_REDIRECT_URI,
                response_type: 'code',
                scope: 'snsapi_login,snsapi_runtime_pcsdk',
                state: '233',
                self_redirect: 'true',
            });
            const officialHeaders = { headers: { 'User-Agent': PCMGR_USER_AGENT } };
            const page = await request(`${QR_CONNECT_URL}?${params}`, cookies, officialHeaders);
            if (page.status < 200 || page.status >= 300) throw new Error(`Unable to create PCMgr WeChat QR session (HTTP ${page.status})`);
            const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
            if (!uuid) throw new Error('Unable to parse the PCMgr WeChat QR session');
            const qr = await request(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, cookies, officialHeaders);
            if (qr.status < 200 || qr.status >= 300) throw new Error(`Unable to download PCMgr WeChat QR image (HTTP ${qr.status})`);
            return {
                session: { cookies, uuid, deviceGuid: guid, channel: 'pcmgr' },
                qr: qr.body,
            };
        }
        // 应用宝 callback 会校验「设备 guid 是否已登记」：扫码前必须先生成并用
        // WebSocket 登记设备身份，同时把该 guid 作为 OAuth 的 state。
        // 缺这一步 callback 必返回 403 RC_NO_AUTH_ERR（YYB v0.3.22 修复点）。
        // 账号重扫时传入已绑定的 guid / qimei36 复用同一设备身份。
        const device = await resolveAppstoreDevice(boundGuid, boundQimei);
        const params = new URLSearchParams({
            appid: OAUTH_APP_ID,
            redirect_uri: `${CALLBACK_URL}?login_type=WX`,
            response_type: 'code',
            scope: 'snsapi_login,snsapi_runtime_pcsdk',
            state: device.guid,
            fast_login: '1',
            self_redirect: 'true',
        });
        const officialHeaders = { headers: { 'User-Agent': APPSTORE_USER_AGENT } };
        const page = await request(`${QR_CONNECT_URL}?${params}`, cookies, officialHeaders);
        if (page.status < 200 || page.status >= 300) throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
        const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString('utf8'))?.[1];
        if (!uuid) throw new Error('Unable to parse the WeChat QR session');
        const qr = await request(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, cookies, officialHeaders);
        if (qr.status < 200 || qr.status >= 300) throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
        return {
            session: { cookies, uuid, deviceGuid: device.guid, deviceQimei36: device.qimei36, channel: 'appstore' },
            qr: qr.body,
        };
    }

    async poll(session: WxLoginSession): Promise<ScanStatus> {
        if (session.oauthCode) return 'authorized';
        const params = new URLSearchParams({ uuid: session.uuid, _: String(Date.now()) });
        const response = await request(`${QR_POLL_URL}?${params}`, session.cookies, {}, 35_000);
        if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
        const body = response.body.toString('utf8');
        const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
        if (errcode === '408') return 'waiting';
        if (errcode === '404') return 'scanned';
        if (errcode === '403') return 'cancelled';
        if (errcode === '402') return 'expired';
        if (errcode === '405') {
            const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
            if (!code) throw new Error('WeChat authorization response did not include a code');
            session.oauthCode = code;
            return 'authorized';
        }
        throw new Error('Unrecognized WeChat QR polling response');
    }

    async confirm(session: WxLoginSession): Promise<{ openid: string; loginBuffer: string }> {
        if (!session.oauthCode) throw new Error('Waiting for scan authorization');

        // ---- 电脑管家渠道：code 换凭据 → 私有协议取 buffer，不走 yybadaccess callback ----
        if (session.channel === 'pcmgr') {
            const guid = String(session.deviceGuid || '');
            if (!guid) throw new Error('PCMgr session missing device guid');
            const creds = await pcmgrExchangeCode(session.oauthCode, guid);
            const loginBuffer = await pcmgrFetchBuffer(creds);
            if (typeof loginBuffer !== 'string' || !loginBuffer) throw new Error('PCMgr login buffer response is invalid');
            session.pcmgrCredentials = creds;
            session.openid = creds.openid || `pcmgr:${creds.accountId}`;
            session.nickname = creds.nickname || '';
            session.loginBuffer = loginBuffer;
            session.cookies.clear();
            return { openid: session.openid, loginBuffer };
        }

        // ---- 应用宝渠道：callback 必须携带与扫码前登记一致的 guid / qimei36，并用官方 UA + Referer ----
        // 缺设备身份时应用宝在校验 code 之前就返回 403 RC_NO_AUTH_ERR。
        const guid = session.deviceGuid || 'web';
        const qimei36 = session.deviceQimei36 || '';
        const params = new URLSearchParams({ login_type: 'WX', code: session.oauthCode, state: guid });
        const callback = await request(`${CALLBACK_URL}?${params}`, session.cookies, {
            headers: {
                'User-Agent': APPSTORE_USER_AGENT,
                'Referer': APPSTORE_REFERER,
                'Cookie': `guid=${guid}; qimei36=${qimei36}`,
            },
        });
        // 对齐 Go 参考实现（qr.go GetLoginBuffer）：微信 callback 经常返回 4xx，
        // 但凭据（openid/accesstoken）已经在重定向链里 Set-Cookie 了。Go 根本不检查
        // status，直接从 cookiejar 取凭据。之前 TS 见到 403 就抛错，导致明明拿到凭据
        // 却失败。改为：只要凭据齐全就继续；确实没有才报错（并带上 cookie dump 便于诊断）。
        if (!session.cookies.find('openid') || !session.cookies.find('accesstoken')) {
            throw new Error(`WeChat authorization callback failed (HTTP ${callback.status}) cookies=${JSON.stringify(session.cookies.dump())}`);
        }
        const nickname = extractNickname(callback.body);
        const openid = requiredCookie(session.cookies, 'openid');
        const accessToken = requiredCookie(session.cookies, 'accesstoken');
        // Go 参考实现还会读 refreshtoken / expires_in / logintype / nickname。
        // 之前 TS 版本把这些全丢了，导致 login_buffer 无法刷新 → 账号每隔几小时就掉线。
        const refreshToken = session.cookies.find('refreshtoken') || '';
        session.refreshToken = refreshToken;
        const payload = JSON.stringify({ extInfo: { listS: { unionid: { value: [openid] }, user_id: { value: [openid] }, access_token: { value: [accessToken] } }, listI: { user_type: { value: [0] } } } });
        const timestamp = String(Date.now());
        const nonce = String(crypto.randomInt(1000, 10000));
        const signature = crypto.createHash('md5').update(`${payload}${timestamp}${LOGIN_BUFFER_ACCESS_KEY}${nonce}`).digest('hex');
        const explicitCookie = `openid=${openid}; accesstoken=${accessToken}${refreshToken ? `; refreshtoken=${refreshToken}` : ''}`;
        const response = await request(LOGIN_BUFFER_URL, session.cookies, {
            method: 'POST', body: payload,
            headers: {
                'Content-Type': 'application/json',
                'Ual-Access-Businessid': 'pc_yyb_auth',
                'Ual-Access-Timestamp': timestamp,
                'Ual-Access-Nonce': nonce,
                'Ual-Access-Signature': signature,
                'Cookie': explicitCookie,
            },
        });
        if (response.status < 200 || response.status >= 300) throw new Error(`Unable to obtain WeChat login buffer (HTTP ${response.status})`);
        const data = JSON.parse(response.body.toString('utf8'));
        const loginBuffer = data?.code === 0 ? data?.ext_info?.list_s?.login_buffer?.value?.[0] : '';
        if (typeof loginBuffer !== 'string' || !loginBuffer) throw new Error('WeChat login buffer response is invalid');
        let userInfoNickname: string | undefined;
        try {
            const userInfo = await fetchUserInfo(session.cookies, openid, accessToken, session.deviceGuid);
            userInfoNickname = extractUserInfoNickname(userInfo);
        } catch {
            // The Go implementation treats profile lookup as best effort.
        }
        session.cookies.clear();
        session.openid = openid;
        session.nickname = userInfoNickname || nickname;
        session.loginBuffer = loginBuffer;
        return { openid, loginBuffer };
    }

    async issueCode(session: WxLoginSession, appId: string): Promise<string> {
        if (!session.loginBuffer) throw new Error('WeChat login session has not been confirmed');
        return getNativeWxLoginCode(session.loginBuffer, appId);
    }

    destroy(session: WxLoginSession): void {
        session.cookies.clear();
        session.oauthCode = undefined;
        session.openid = undefined;
        session.nickname = undefined;
        session.loginBuffer = undefined;
        session.refreshToken = undefined;
        session.deviceGuid = undefined;
        session.deviceQimei36 = undefined;
        session.channel = undefined;
        session.pcmgrCredentials = undefined;
    }
}
