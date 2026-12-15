export {};
/**
 * 授权（License）模块
 *
 * 用于把农场助手分发给第三方用户：
 *   - 私钥只保存在发行方（管理员）手里，用它签发「兑换码」。
 *   - 租户实例只内置公钥，兑换码在本地离线验签，不需要联网授权服务器。
 *   - 兑换码内含到期时间戳，到期后实例自动降级为只读（停止跑农场，但保留面板查看）。
 *
 * 环境变量：
 *   FARM_LICENSE_MODE=disabled|enabled   disabled=不启用授权（主实例默认）
 *   FARM_LICENSE_PUBLIC_KEY=<base64>     租户实例必填，Ed25519 公钥（SPKI DER 的 base64）
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { getDataFile, ensureDataDir } = require('../../config/runtime-paths');
const { createModuleLogger } = require('../../services/logger');

const logger: any = createModuleLogger('license');

const LICENSE_FILE = 'license.json';
/** 兑换码格式：FARM-<base32(载荷)>-<base32(签名)> */
const CODE_PREFIX = 'FARM';
/** 载荷字段 */
interface LicensePayload {
    /** 签发时间戳（毫秒） */
    iat: number;
    /** 到期时间戳（毫秒） */
    exp: number;
    /** 授权给谁（备注/用户名，可空） */
    sub?: string;
    /** 授权天数（便于展示） */
    days?: number;
    /** 允许登录的农场账号数量上限（不签则用默认值） */
    max?: number;
}

/** 默认农场账号配额：每个租户最多 3 个 */
const DEFAULT_MAX_ACCOUNTS = 3;

interface LicenseRecord {
    /** 已兑换的兑换码原文 */
    code: string;
    /** 到期时间戳 */
    expiresAt: number;
    /** 兑换时间戳 */
    activatedAt: number;
    /** 备注 */
    subject?: string;
    /** 农场账号数量上限（来自签名载荷，不可被本地篡改） */
    maxAccounts: number;
}

export interface LicenseStatus {
    /** 是否启用了授权校验 */
    enabled: boolean;
    /** 是否已兑换过 */
    activated: boolean;
    /** 是否已过期 */
    expired: boolean;
    /** 当前是否处于「只读降级」状态 */
    readOnly: boolean;
    /** 到期时间戳；未兑换时为 0 */
    expiresAt: number;
    /** 剩余毫秒数 */
    remainingMs: number;
    /** 备注 */
    subject?: string;
    /** 允许登录的农场账号数量上限（0 表示不限制） */
    maxAccounts: number;
    /** 未兑换原因 / 错误提示 */
    message?: string;
}

let cached: LicenseRecord | null = null;
let cachedLoaded = false;
let cachedMtime = 0;

/**
 * 归一化账号配额。
 * 载荷里没签 max 时用默认值 3；显式签 0 表示不限制。
 */
function normalizeMaxAccounts(value: unknown): number {
    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_MAX_ACCOUNTS;
    if (parsed === 0) return 0;
    return Math.max(1, parsed);
}

function mode(): string {
    return String(process.env.FARM_LICENSE_MODE || 'disabled').trim().toLowerCase();
}

function isEnabled(): boolean {
    return mode() === 'enabled';
}

function publicKeyBuffer(): Buffer | null {
    const raw = String(process.env.FARM_LICENSE_PUBLIC_KEY || '').trim();
    if (!raw) return null;
    try {
        return Buffer.from(raw, 'base64');
    } catch {
        return null;
    }
}

function licenseFilePath(): string {
    return getDataFile(LICENSE_FILE);
}

/** Base32 编码（RFC4648 变体，去掉填充，使用 0-9A-V 不含易混字符） */
const B32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32Encode(buf: Buffer): string {
    let bits = 0;
    let value = 0;
    let output = '';
    for (const byte of buf) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            output += B32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) output += B32_ALPHABET[(value << (5 - bits)) & 31];
    return output;
}

/**
 * Base32 解码。
 *
 * 注意：JS 的位运算是 32 位有符号整数，累积超过 32 位会溢出，
 * 导致长载荷被解错（实测会差几毫秒甚至错位）。这里用倍增法累积，
 * 只在取出字节时才做位运算，避免溢出。
 */
function base32Decode(text: string): Buffer {
    const bytes: number[] = [];
    let acc = 0;   // 已累积的比特数
    let value = 0; // 累积值（用普通 number，不溢出）
    for (const ch of String(text || '').toUpperCase()) {
        if (ch === '=' || ch === '-' || ch === ' ') continue;
        const idx = B32_ALPHABET.indexOf(ch);
        if (idx < 0) throw new Error('兑换码含有非法字符');
        value = value * 32 + idx;
        acc += 5;
        if (acc >= 8) {
            acc -= 8;
            bytes.push(Math.floor(value / Math.pow(2, acc)) & 0xff);
            value = value % Math.pow(2, acc);
        }
    }
    return Buffer.from(bytes);
}

/** 解析并验签兑换码。返回载荷或抛错。 */
function verifyCode(code: string): LicensePayload {
    const raw = String(code || '').trim();
    if (!raw) throw new Error('请输入兑换码');

    const parts = raw.split('-');
    if (parts.length < 3 || parts[0].toUpperCase() !== CODE_PREFIX) {
        throw new Error('兑换码格式不正确');
    }
    const payloadPart = parts[1];
    const signaturePart = parts.slice(2).join('-');
    if (!payloadPart || !signaturePart) throw new Error('兑换码格式不正确');

    const pub = publicKeyBuffer();
    if (!pub) throw new Error('本实例未配置授权公钥，无法兑换');

    let payloadBuf: Buffer;
    let signature: Buffer;
    try {
        payloadBuf = base32Decode(payloadPart);
        signature = base32Decode(signaturePart);
    } catch (error: any) {
        throw new Error(`兑换码解析失败: ${error?.message || error}`);
    }

    let key: any;
    try {
        key = crypto.createPublicKey({ key: pub, format: 'der', type: 'spki' });
    } catch (error: any) {
        throw new Error(`授权公钥无效: ${error?.message || error}`);
    }
    let ok = false;
    try {
        ok = crypto.verify(null, payloadBuf, key, signature);
    } catch {
        ok = false;
    }
    if (!ok) throw new Error('兑换码签名校验失败，码无效或已被篡改');

    let payload: LicensePayload;
    try {
        payload = JSON.parse(payloadBuf.toString('utf8'));
    } catch {
        throw new Error('兑换码内容损坏');
    }
    if (!payload || typeof payload !== 'object' || !Number.isFinite(Number(payload.exp))) {
        throw new Error('兑换码内容缺少有效期');
    }
    return payload;
}

function loadRecord(): LicenseRecord | null {
    // 用文件 mtime 判断缓存是否过期：
    // 管理员在服务器上直接改 license.json 续期时，实例要能立刻感知。
    const file = licenseFilePath();
    let mtimeMs = 0;
    try {
        mtimeMs = fs.statSync(file).mtimeMs;
    } catch {
        mtimeMs = 0;
    }
    if (cachedLoaded && mtimeMs === cachedMtime) return cached;

    cachedLoaded = true;
    cachedMtime = mtimeMs;
    try {
        if (!fs.existsSync(file)) {
            cached = null;
            return null;
        }
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || typeof data !== 'object' || !Number.isFinite(Number(data.expiresAt))) {
            cached = null;
            return null;
        }

        // 【安全关键】必须重新验签，并以「签名载荷里的 exp」为唯一权威到期时间。
        // 否则租户方只要能改动自己的 license.json（改 expiresAt、或塞一个自己编的
        // code 字段），就能绕过到期限制 —— 那等于卖时长形同虚设。
        // 私钥只在发行方机器上，租户侧无法签出能通过验签的码，所以这条路是堵死的。
        let payload: LicensePayload | null = null;
        try {
            payload = verifyCode(String(data.code || ''));
        } catch (error: any) {
            logger.warn('授权码验签失败，视为未授权', {
                error: error?.message || String(error),
            });
            cached = null;
            return null;
        }

        const expiresAt = Number(payload!.exp);
        if (!Number.isFinite(expiresAt)) {
            cached = null;
            return null;
        }

        cached = {
            code: String(data.code || ''),
            expiresAt,
            activatedAt: Number(data.activatedAt) || Date.now(),
            subject: payload!.sub ? String(payload!.sub) : undefined,
            // 配额同样只认签名载荷里的值，本地文件里的 maxAccounts 不可信。
            maxAccounts: normalizeMaxAccounts(payload!.max),
        };
    } catch (error: any) {
        logger.warn('读取授权文件失败', { error: error?.message || String(error) });
        cached = null;
    }
    return cached;
}

function saveRecord(record: LicenseRecord): void {
    ensureDataDir();
    fs.writeFileSync(licenseFilePath(), JSON.stringify(record, null, 2), 'utf8');
    try {
        if (process.platform !== 'win32') fs.chmodSync(licenseFilePath(), 0o600);
    } catch { /* 权限设置失败不影响功能 */ }
    cached = record;
    cachedLoaded = true;
    try {
        cachedMtime = fs.statSync(licenseFilePath()).mtimeMs;
    } catch {
        cachedMtime = 0;
    }
}

/** 清除缓存（重新兑换后调用） */
function resetCache(): void {
    cached = null;
    cachedLoaded = false;
    cachedMtime = 0;
}

/** 当前授权状态 */
function getStatus(): LicenseStatus {
    const enabled = isEnabled();
    if (!enabled) {
        return {
            enabled: false,
            activated: true,
            expired: false,
            readOnly: false,
            expiresAt: 0,
            remainingMs: Number.POSITIVE_INFINITY,
            // 主实例不启用授权校验，因此也不限制账号数量。
            maxAccounts: 0,
        };
    }

    const record = loadRecord();
    if (!record) {
        return {
            enabled: true,
            activated: false,
            expired: true,
            readOnly: true,
            expiresAt: 0,
            remainingMs: 0,
            maxAccounts: DEFAULT_MAX_ACCOUNTS,
            message: '尚未兑换授权码，请先兑换后使用',
        };
    }

    const now = Date.now();
    const expired = record.expiresAt <= now;
    return {
        enabled: true,
        activated: true,
        expired,
        readOnly: expired,
        expiresAt: record.expiresAt,
        remainingMs: Math.max(0, record.expiresAt - now),
        subject: record.subject,
        maxAccounts: record.maxAccounts,
        message: expired ? '授权已到期，农场已停止运行，请续费兑换码' : undefined,
    };
}

/**
 * 当前允许的农场账号数量上限。
 * 返回 0 表示不限制（主实例 / 未启用授权校验）。
 */
function getMaxAccounts(): number {
    if (!isEnabled()) return 0;
    const record = loadRecord();
    if (!record) return DEFAULT_MAX_ACCOUNTS;
    return record.maxAccounts;
}

/** 授权是否有效（可正常运行农场） */
function isValid(): boolean {
    const status = getStatus();
    return !status.enabled || (!status.expired && status.activated);
}

/** 是否处于只读降级 */
function isReadOnly(): boolean {
    const status = getStatus();
    return status.enabled && status.readOnly;
}

/** 兑换授权码 */
function redeem(code: string): LicenseStatus {
    if (!isEnabled()) {
        throw new Error('本实例未启用授权校验');
    }
    const payload = verifyCode(code);
    const now = Date.now();
    const expiresAt = Number(payload.exp);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        throw new Error('该兑换码已过期，请重新签发');
    }

    const record: LicenseRecord = {
        code: String(code || '').trim(),
        expiresAt,
        activatedAt: now,
        subject: payload.sub ? String(payload.sub) : undefined,
        maxAccounts: normalizeMaxAccounts(payload.max),
    };
    saveRecord(record);
    resetCache();
    logger.info('授权兑换成功', {
        expiresAt: new Date(expiresAt).toISOString(),
        subject: record.subject,
        days: payload.days,
        maxAccounts: record.maxAccounts,
    });
    return getStatus();
}

/**
 * 供发行方（管理员）使用的签发函数。
 * 仅在持有私钥的机器上调用，租户实例没有私钥，无法自行签发。
 */
function issueCode(options: {
    privateKeyPem: string;
    days?: number;
    expiresAt?: number;
    subject?: string;
    maxAccounts?: number;
}): string {
    const days = Math.max(1, Math.floor(Number(options.days) || 0));
    let exp = Number(options.expiresAt) || 0;
    if (!exp) {
        if (!days) throw new Error('必须提供 days 或 expiresAt');
        exp = Date.now() + days * 24 * 60 * 60 * 1000;
    }
    if (exp <= Date.now()) throw new Error('到期时间必须晚于当前时间');

    const payload: LicensePayload = {
        iat: Date.now(),
        exp,
        days: days || undefined,
        sub: options.subject ? String(options.subject).trim() : undefined,
        max: normalizeMaxAccounts(options.maxAccounts),
    };
    const payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const key = crypto.createPrivateKey(options.privateKeyPem);
    const signature = crypto.sign(null, payloadBuf, key);
    return `${CODE_PREFIX}-${base32Encode(payloadBuf)}-${base32Encode(signature)}`;
}

/** 生成一对 Ed25519 密钥（仅发行方执行一次） */
function generateKeyPair(): { publicKeyBase64: string; privateKeyPem: string } {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    return { publicKeyBase64, privateKeyPem };
}

/** 供发行方 CLI 使用：从文件读私钥签发 */
function issueCodeFromKeyFile(keyFile: string, options: { days?: number; expiresAt?: number; subject?: string; maxAccounts?: number }): string {
    const pem = fs.readFileSync(path.resolve(keyFile), 'utf8');
    return issueCode({ privateKeyPem: pem, ...options });
}

module.exports = {
    isEnabled,
    getStatus,
    getMaxAccounts,
    isValid,
    isReadOnly,
    redeem,
    issueCode,
    issueCodeFromKeyFile,
    generateKeyPair,
    verifyCode,
    resetCache,
    DEFAULT_MAX_ACCOUNTS,
};
