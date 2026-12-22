import crypto from 'node:crypto';
import { pcmgrCall, pbInt, pbBytes, PcmgrError } from './pcmgr-protocol';
import { parsePb } from './pcmgr-protocol';

/**
 * PCMgr（腾讯电脑管家）扫码凭据链路。
 * 复刻 YYB-Go-Enhanced internal/pcmgr/{client.go,buffer.go}。
 * 仅 QQ 农场平台使用，不动 YYB。
 */

export const PCMGR_HOST_APP_ID = 'wx5cd60c5d4817a188';
const EXCHANGE_URL = 'https://jprx.m.qq.com/data/3078/forward';

export interface PcmgrCredentials {
    accountId: number;
    loginKey: string;
    clientGuid: string;   // 32 位小写 hex（16 字节）
    openid: string;
    unionid: string;
    nickname: string;
    avatar: string;
    renewedAt: number;
    renewInterval: number;
}

/** 生成 32 位小写 hex 设备 guid（16 字节），对齐 Go hex.DecodeString 长度校验。 */
export function newPcmgrGuid(): string {
    return crypto.randomBytes(16).toString('hex').toLowerCase();
}

export function validatePcmgrCredentials(c: PcmgrCredentials): boolean {
    if (!Number.isFinite(c.accountId) || c.accountId <= 0) return false;
    if (!c.loginKey || c.loginKey.length < 1 || c.loginKey.length > 1024) return false;
    if (!/^[0-9a-f]{32}$/.test(c.clientGuid)) return false;
    return true;
}

/** 续期调度（对齐 Go NextRenewAt）：未知间隔按 1 天；已知间隔按半周期，<15 天按 60 秒。 */
export function nextRenewAt(c: PcmgrCredentials): number {
    let delay = 86400;
    if (c.renewInterval > 0) {
        delay = Math.floor(c.renewInterval / 2);
        if (c.renewInterval < 15 * 86400) delay = 60;
    }
    return c.renewedAt + delay;
}

/** OAuth code -> 凭据（POST jprx.m.qq.com/data/3078/forward） */
export async function pcmgrExchangeCode(code: string, guid: string): Promise<PcmgrCredentials> {
    if (!code || !code.trim()) throw new PcmgrError('PCMgr authorize code missing');
    const body = JSON.stringify({
        req: { platType: 3, loginAccType: 32, authCode: code, clientGuid: guid },
    });
    const resp = await fetch(EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(30_000),
    });
    if (resp.status !== 200) throw new PcmgrError(`PCMgr code exchange HTTP ${resp.status}`);
    let result: any;
    try {
        result = JSON.parse(await resp.text());
    } catch {
        throw new PcmgrError('invalid PCMgr code exchange response');
    }
    const v = result?.data?.resp;
    if (result?.ret == null || v?.retCode == null) throw new PcmgrError('PCMgr code exchange missing result');
    if (result.ret !== 0 || v.retCode !== 0) {
        throw new PcmgrError(`PCMgr code exchange rejected: gateway=${result.ret} business=${v.retCode}`);
    }
    // scope 必须包含 snsapi_runtime_pcsdk（小程序运行时凭据）
    let scopes: string[] = [];
    if (Array.isArray(v.wxscope)) scopes = v.wxscope.map(String);
    else if (typeof v.wxscope === 'string' && v.wxscope) scopes = v.wxscope.split(',');
    if (!scopes.some((s) => s.trim() === 'snsapi_runtime_pcsdk')) {
        throw new PcmgrError('PCMgr authorization missing mini-program scope');
    }
    const accountId = Number(v.accountId);
    if (!Number.isFinite(accountId) || accountId <= 0) throw new PcmgrError('invalid PCMgr account identity');
    let renewInterval = Number(v.renewalTime);
    if (!Number.isFinite(renewInterval) || renewInterval < 0 || renewInterval > 365 * 86400) renewInterval = 0;
    const third = v.thirdPartyAccInfo || {};
    const creds: PcmgrCredentials = {
        accountId,
        loginKey: String(v.loginkey || ''),
        clientGuid: guid,
        openid: String(third.bindAccount || ''),
        unionid: String(third.unionId || ''),
        nickname: String(third.nickName || ''),
        avatar: String(third.headUrl || ''),
        renewedAt: Math.floor(Date.now() / 1000),
        renewInterval,
    };
    if (!validatePcmgrCredentials(creds)) throw new PcmgrError('invalid PCMgr credentials');
    return creds;
}

/** 解析 cmd 20138 业务响应（对齐 Go ParseBufferResponse） */
export function parseBufferResponse(raw: Buffer): string {
    if (!raw.length || raw.length > 2_000_000) throw new PcmgrError('invalid PCMgr response size');
    let code = 0;
    let buffer = '';
    const seen = new Set<number>();
    let o = 0;
    // 复用协议层 varint 读取：通过 parsePb 无法拿到原始 tag，这里内联一个最小解析。
    function readVarint(buf: Buffer, off: number): [bigint, number] {
        let n = 0n, shift = 0n, p = off;
        for (; p < buf.length; p++) {
            const x = buf[p];
            n |= BigInt(x & 0x7f) << shift;
            if (!(x & 0x80)) return [n, p + 1];
            shift += 7n;
        }
        throw new PcmgrError('malformed PCMgr response tag');
    }
    while (o < raw.length) {
        const [tag, a] = readVarint(raw, o);
        o = a;
        const num = Number(tag >> 3n);
        const typ = Number(tag & 7n);
        if (num <= 5) {
            if (seen.has(num) || (num === 1 && typ !== 0) || (num !== 1 && typ !== 2)) {
                throw new PcmgrError('invalid PCMgr response field');
            }
            seen.add(num);
        }
        if (num === 1) {
            const [val, z] = readVarint(raw, o);
            o = z;
            if (val !== BigInt(BigInt.asIntN(32, val))) throw new PcmgrError('PCMgr result outside int32 range');
            code = Number(BigInt.asIntN(32, val));
        } else if (num === 3) {
            const [len, z] = readVarint(raw, o);
            o = z;
            const end = o + Number(len);
            if (end > raw.length) throw new PcmgrError('malformed PCMgr buffer');
            buffer = raw.subarray(o, end).toString('utf8');
            o = end;
        } else {
            // 跳过未知字段
            if (typ === 0) { [, o] = readVarint(raw, o); }
            else if (typ === 2) { const [len, z] = readVarint(raw, o); o = z + Number(len); }
            else if (typ === 5) o += 4;
            else if (typ === 1) o += 8;
            else throw new PcmgrError('malformed PCMgr response value');
            if (o > raw.length) throw new PcmgrError('malformed PCMgr response value');
        }
    }
    if (code !== 0) throw new PcmgrError(`PCMgr GetLoginBuffer rejected: code=${code}`, undefined, code);
    if (!buffer) throw new PcmgrError('PCMgr response has no login buffer');
    return buffer;
}

/** 凭据 -> loginBuffer（cmd 20138） */
export async function pcmgrFetchBuffer(creds: PcmgrCredentials): Promise<string> {
    if (!validatePcmgrCredentials(creds)) throw new PcmgrError('invalid PCMgr credentials');
    const guid = Buffer.from(creds.clientGuid, 'hex');
    const req = Buffer.concat([
        pbInt(1, BigInt(creds.accountId)),
        pbBytes(2, Buffer.from(creds.loginKey, 'utf8')),
        pbBytes(3, Buffer.from(creds.clientGuid, 'utf8')),
    ]);
    const raw = await pcmgrCall(20138, guid, req);
    return parseBufferResponse(raw);
}

/** 续期（cmd 20042），返回更新后的凭据 */
export async function pcmgrRenew(creds: PcmgrCredentials): Promise<PcmgrCredentials> {
    if (!validatePcmgrCredentials(creds)) throw new PcmgrError('invalid PCMgr credentials');
    const guid = Buffer.from(creds.clientGuid, 'hex');
    const req = Buffer.concat([
        pbInt(1, 2n),
        pbInt(2, BigInt(creds.accountId)),
        pbBytes(3, Buffer.from(creds.loginKey, 'utf8')),
        pbBytes(4, Buffer.from(creds.clientGuid, 'utf8')),
    ]);
    const raw = await pcmgrCall(20042, guid, req);
    const v = parsePb(raw);
    const resultCode = v.get(1)?.n ?? 0n;
    if (resultCode !== 0n) throw new PcmgrError(`PCMgr command 20042 rejected: code=${resultCode}`, 20042, Number(resultCode));
    if (v.get(2)?.n !== 2n || v.get(3)?.n !== BigInt(creds.accountId) ||
        v.get(4)?.wire !== 2 || (v.get(5)?.n ?? 0n) < 1n || (v.get(5)?.n ?? 0n) > 0x7fffffffn) {
        throw new PcmgrError('PCMgr renewal identity or interval mismatch');
    }
    const updated: PcmgrCredentials = {
        ...creds,
        loginKey: v.get(4)!.b.toString('utf8'),
        renewInterval: Number(v.get(5)!.n),
        renewedAt: Math.floor(Date.now() / 1000),
    };
    if (!validatePcmgrCredentials(updated)) throw new PcmgrError('invalid PCMgr credentials after renewal');
    return updated;
}

/** 凭据是否过期（PCMgr 用自身续期调度判定） */
export function pcmgrExpired(creds: PcmgrCredentials, skewSec = 0): boolean {
    return Math.floor(Date.now() / 1000) + skewSec >= nextRenewAt(creds);
}

/** 凭据序列化/反序列化（落盘 accounts.json） */
export function pcmgrToMap(c: PcmgrCredentials): Record<string, any> {
    return {
        account_id: c.accountId, loginkey: c.loginKey, client_guid: c.clientGuid,
        openid: c.openid, unionid: c.unionid, nickname: c.nickname, avatar: c.avatar,
        renewed_at: c.renewedAt, next_renew_len: c.renewInterval,
    };
}

export function pcmgrFromMap(m: any): PcmgrCredentials | undefined {
    if (!m || typeof m !== 'object') return undefined;
    const c: PcmgrCredentials = {
        accountId: Number(m.account_id ?? m.accountId ?? 0),
        loginKey: String(m.loginkey ?? m.loginKey ?? ''),
        clientGuid: String(m.client_guid ?? m.clientGuid ?? '').toLowerCase(),
        openid: String(m.openid ?? ''),
        unionid: String(m.unionid ?? ''),
        nickname: String(m.nickname ?? ''),
        avatar: String(m.avatar ?? ''),
        renewedAt: Number(m.renewed_at ?? m.renewedAt ?? 0),
        renewInterval: Number(m.next_renew_len ?? m.renewInterval ?? 0),
    };
    return validatePcmgrCredentials(c) ? c : undefined;
}
