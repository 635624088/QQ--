export {};
/**
 * 推送接口封装（基于 pushoo）
 */

const crypto = require('node:crypto');
const axios = require('axios').default;
const pushoo = require('pushoo').default;

const DINGTALK_WEBHOOK_PREFIX = 'https://oapi.dingtalk.com/robot/send?access_token=';
const MEOW_DEFAULT_BASE_URL = 'https://api.chuckfang.com';
const PUSHPLUS_DEFAULT_ENDPOINT = 'http://www.pushplus.plus/send';
// PushPlus 单条内容上限约 2 万字符，超过会被服务端拒绝（"发送内容过大"）。
const PUSHPLUS_CONTENT_LIMIT = 18000;

function assertRequiredText(name: string, value: any): string {
    const text: string = String(value || '').trim();
    if (!text) {
        throw new Error(`${name} 不能为空`);
    }
    return text;
}

function createDingTalkSign(secretInput: any, timestampInput: any): string {
    const secret = assertRequiredText('钉钉加签密钥', secretInput);
    const timestamp = Math.trunc(Number(timestampInput));
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
        throw new Error('钉钉加签时间戳无效');
    }
    return crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}\n${secret}`, 'utf8')
        .digest('base64');
}

function buildDingTalkWebhook(endpointInput: any, tokenInput: any, secretInput: any = '', timestampInput: any = Date.now()): string {
    const endpoint = String(endpointInput || '').trim();
    const token = String(tokenInput || '').trim();
    const credential = assertRequiredText('钉钉 Webhook 地址', endpoint || token);
    const rawUrl = /^https?:\/\//i.test(credential)
        ? credential
        : `${DINGTALK_WEBHOOK_PREFIX}${encodeURIComponent(credential)}`;

    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error('钉钉 Webhook 地址格式无效');
    }
    const isOfficialWebhook = url.protocol === 'https:'
        && url.hostname.toLowerCase() === 'oapi.dingtalk.com'
        && url.pathname === '/robot/send'
        && !!url.searchParams.get('access_token');
    if (!isOfficialWebhook) {
        throw new Error('钉钉 Webhook 地址格式无效');
    }

    const secret = String(secretInput || '').trim();
    if (secret) {
        const timestamp = Math.trunc(Number(timestampInput));
        const sign = createDingTalkSign(secret, timestamp);
        url.searchParams.set('timestamp', String(timestamp));
        url.searchParams.set('sign', sign);
    }
    return url.toString();
}

async function sendDingTalkMessage(payload: any): Promise<any> {
    const url = buildDingTalkWebhook(payload.endpoint, payload.token, payload.secret);
    const title = assertRequiredText('title', payload.title);
    const content = assertRequiredText('content', payload.content);
    const response = await axios.post(url, {
        msgtype: 'text',
        text: {
            content: `${title}\n${content}`,
        },
    });
    return response.data;
}

/**
 * 发送 MeoW 推送（鸿蒙 MeoW 消息推送 API）
 * @param payload
 * @param payload.token 必填 用户昵称（作为路径参数）
 * @param payload.endpoint 可选 自定义接口地址（默认 https://api.chuckfang.com）
 * @param payload.title 必填 推送标题
 * @param payload.content 必填 推送内容
 * @returns MeoW 推送结果
 */
async function sendMeowMessage(payload: any): Promise<any> {
    const nickname = assertRequiredText('MeoW 昵称', payload.token);
    const title = assertRequiredText('title', payload.title);
    const content = assertRequiredText('content', payload.content);
    const baseUrl = String(payload.endpoint || MEOW_DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(baseUrl)) {
        throw new Error('MeoW 接口地址格式无效');
    }
    const url = `${baseUrl}/${encodeURIComponent(nickname)}`;
    const response = await axios.post(url, {
        title,
        msg: content,
    });
    const data: any = (response && response.data && typeof response.data === 'object') ? response.data : {};
    const status: number = Number(data.status);
    if (Number.isFinite(status) && status !== 200) {
        // MeoW 业务状态码非 200 视为失败，转为 error 结构便于统一结果判断
        return {
            status,
            error: {
                message: String(data.msg || data.message || 'MeoW 推送失败'),
            },
        };
    }
    return data;
}

/**
 * 发送推送
 * @param payload
 * @param payload.channel 必填 推送渠道（pushoo 平台名，如 webhook）
 * @param payload.endpoint Webhook 接口地址（webhook、dingtalk 渠道使用）
 * @param payload.token 除 webhook、dingtalk 外的渠道必填；兼容旧版钉钉 access token
 * @param payload.secret 钉钉机器人加签密钥（可选）
 * @param payload.title 必填 推送标题
 * @param payload.content 必填 推送内容
 * @returns 推送结果
 */
async function sendPushooMessage(payload: any = {}): Promise<{ ok: boolean; code: string; msg: string; raw: any }> {
    const channel: string = assertRequiredText('channel', payload.channel);
    const endpoint: string = String(payload.endpoint || '').trim();
    const rawToken: string = String(payload.token || '').trim();
    const secret: string = String(payload.secret || '').trim();
    const token: string = channel === 'webhook' || channel === 'dingtalk'
        ? rawToken
        : assertRequiredText('token', rawToken);
    const title: string = assertRequiredText('title', payload.title);
    const content: string = assertRequiredText('content', payload.content);

    const options: any = {};
    if (channel === 'webhook') {
        const url: string = assertRequiredText('endpoint', endpoint);
        options.webhook = { url, method: 'POST' };
    }

    const request: any = { title, content };
    if (token) request.token = token;
    if (channel === 'webhook') request.options = options;

    const result: any = channel === 'dingtalk'
        ? await sendDingTalkMessage({ endpoint, token, secret, title, content })
        : channel === 'meow'
            ? await sendMeowMessage({ endpoint, token, title, content })
            : await pushoo(channel, request);

    const raw: any = (result && typeof result === 'object') ? result : { data: result };
    const hasError: boolean = !!(raw && raw.error);
    const code: string = String(raw.code || raw.errcode || (hasError ? 'error' : 'ok'));
    const message: string = String(raw.msg || raw.errmsg || raw.message || (hasError ? (raw.error.message || 'push failed') : 'ok'));
    const ok: boolean = !hasError && (
        code.trim().toLowerCase() === 'ok'
        || code.trim().toLowerCase() === '0'
        || code.trim().toLowerCase() === ''
        || code.trim().toLowerCase() === 'success'
        || (Number.isFinite(Number(code)) && Number(code) >= 200 && Number(code) < 300)
        || String(raw.status || '').trim().toLowerCase() === 'success'
        || raw.success === true
    );

    return {
        ok,
        code,
        msg: message,
        raw,
    };
}

/**
 * 直接调用 PushPlus 的 html 模板推送图片（登录二维码）。
 *
 * pushoo 库里的 pushplus 渠道固定使用 markdown 模板，没法内联图片；
 * 这里绕过 pushoo 直连 PushPlus 接口，用 html 模板把二维码 base64 内联到正文里，
 * 这样手机收到通知就能直接扫码，不用再打开管理面板。
 *
 * PushPlus 单条内容上限约 2 万字符，而微信登录二维码的 base64 有 6 万多字符，
 * 直接内联会被服务端拒掉（"发送内容过大"）。所以允许同时传 imageUrl：
 * 当内联图片超限时改用远程地址，由客户端渲染时自行去取图。
 *
 * @param payload
 * @param payload.token 必填 PushPlus token
 * @param payload.title 必填 推送标题
 * @param payload.text 必填 正文文字说明
 * @param payload.imageDataUrl 图片 data URL（data:image/png;base64,... ）
 * @param payload.imageUrl 远程图片地址（内联超限时使用）
 */
async function sendPushPlusImage(payload: any = {}): Promise<{ ok: boolean; code: string; msg: string; raw: any }> {
    const token: string = assertRequiredText('token', payload.token);
    const title: string = assertRequiredText('title', payload.title);
    const text: string = assertRequiredText('text', payload.text);
    const imageDataUrl: string = String(payload.imageDataUrl || '').trim();
    const imageUrl: string = String(payload.imageUrl || '').trim();
    if (!imageDataUrl && !imageUrl) {
        throw new Error('图片不能为空');
    }
    const endpoint: string = String(payload.endpoint || PUSHPLUS_DEFAULT_ENDPOINT).trim();

    // 内容超限时优先退回远程图片地址
    const useRemote = !imageDataUrl || imageDataUrl.length > PUSHPLUS_CONTENT_LIMIT;
    const src = useRemote ? imageUrl : imageDataUrl;
    if (!src) {
        throw new Error('图片不能为空');
    }

    const html = [
        `<p style="margin:0 0 10px;">${text.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`,
        `<p style="margin:0;"><img src="${src}" width="260" alt="登录二维码" /></p>`,
    ].join('');

    let response: any;
    try {
        response = await axios.post(endpoint, { token, title, content: html, template: 'html' }, {
            timeout: 20_000,
            validateStatus: () => true,
        });
    }
    catch (error: any) {
        const reason = error?.message ? String(error.message) : String(error || 'unknown error');
        return { ok: false, code: 'error', msg: `PushPlus 请求失败: ${reason}`, raw: null };
    }

    const raw: any = (response && typeof response.data === 'object') ? response.data : { code: response?.status };
    const code = String(raw.code ?? raw.errcode ?? '');
    const numericCode = Number(code);
    const ok = Number.isFinite(numericCode) && numericCode >= 200 && numericCode < 300;
    const detail = String(raw.msg || raw.errmsg || raw.message || (ok ? 'ok' : 'push failed'));
    return {
        ok,
        code,
        msg: ok ? detail : `${detail}${raw.data ? `（${raw.data}）` : ''}`,
        raw,
    };
}

module.exports = {
    buildDingTalkWebhook,
    createDingTalkSign,
    sendMeowMessage,
    sendPushooMessage,
    sendPushPlusImage,
};
