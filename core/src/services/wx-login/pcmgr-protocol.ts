import crypto from 'node:crypto';

/**
 * PCMgr（腾讯电脑管家）私有传输协议。
 *
 * 逐字节复刻 YYB-Go-Enhanced internal/pcmgr/transport.go：
 *   - RSA bootstrap (command 395) 协商 AES-GCM 会话密钥
 *   - 56 字节自定义包头 + protobuf envelope
 *   - 业务命令 20138（取 loginBuffer）/ 20042（续期）
 *
 * 本模块仅依赖 node 内置 crypto/fetch，不引入新依赖。
 * 严禁修改 YYB；本文件属于 QQ 农场平台。
 */

const NATIVE_ENDPOINT = 'http://conna.gj.qq.com/';
const NATIVE_PUBLIC_KEY_B64 =
    'MIGJAoGBAL6yyUhfCwUl37nvZ1Y3wqLxdIeuM1HegcWfoyWW9TJ3PF/Y8VSgdyuJjsN14F608TG5SlGagfT+i3j7JMqKI/Bq6F+nMISkgvMtrQ5NDsbGwerhop1R3MRxIjkNW4ZBtkElF3QbR41K1vpXRtl1goTbL1YTEm75EHNlFoDBIverAgMBAAE=';

// KV 类型 -> 固定宽度（字节）。-1/0 表示变长，需读 4 字节长度前缀。
const KV_WIDTHS = [0, 1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 16, 20, -1, -1, -1, -1, 4, -1, 0];

export class PcmgrError extends Error {
    constructor(message: string, public readonly cmd?: number, public readonly code?: number) {
        super(message);
    }
}

/* ----------------------------- protobuf ----------------------------- */

function varint(n: bigint | number): Buffer {
    let v = BigInt(n);
    const out: number[] = [];
    do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v) b |= 0x80;
        out.push(b);
    } while (v);
    return Buffer.from(out);
}

function readVarint(buf: Buffer, offset: number): [bigint, number] {
    let n = 0n;
    let shift = 0n;
    let o = offset;
    for (; o < buf.length; o++) {
        const x = buf[o];
        n |= BigInt(x & 0x7f) << shift;
        if (!(x & 0x80)) return [n, o + 1];
        shift += 7n;
        if (shift > 70n) throw new PcmgrError('PCMgr protobuf varint overflow');
    }
    throw new PcmgrError('PCMgr protobuf truncated varint');
}

export function pbInt(field: number, v: bigint | number): Buffer {
    return Buffer.concat([varint((field << 3) | 0), varint(v)]);
}

export function pbBytes(field: number, b: Buffer): Buffer {
    return Buffer.concat([varint((field << 3) | 2), varint(BigInt(b.length)), b]);
}

interface PbValue { wire: number; n: bigint; b: Buffer }

export function parsePb(raw: Buffer): Map<number, PbValue> {
    const out = new Map<number, PbValue>();
    let o = 0;
    while (o < raw.length) {
        const [tag, a] = readVarint(raw, o);
        o = a;
        const field = Number(tag >> 3n);
        const wire = Number(tag & 7n);
        if (field <= 0) throw new PcmgrError('invalid PCMgr protobuf field');
        if (out.has(field)) throw new PcmgrError('duplicate PCMgr protobuf field');
        let v: PbValue;
        if (wire === 0) {
            const [n, z] = readVarint(raw, o);
            o = z;
            v = { wire, n, b: Buffer.alloc(0) };
        } else if (wire === 2) {
            const [len, z] = readVarint(raw, o);
            o = z;
            const end = o + Number(len);
            if (end > raw.length) throw new PcmgrError('truncated PCMgr protobuf');
            v = { wire, n: 0n, b: raw.subarray(o, end) };
            o = end;
        } else {
            throw new PcmgrError('invalid PCMgr protobuf wire type');
        }
        out.set(field, v);
    }
    return out;
}

/* ----------------------------- 包头 / nonce ----------------------------- */

export function packetHeader(cmd: number, seq: number, size: number): Buffer {
    const b = Buffer.alloc(56);
    b.writeUInt16BE(11, 0);
    b.writeUInt16BE(cmd, 2);
    b.writeUInt16BE(56, 4);
    b.writeUInt16BE(0x5200, 6);
    b.writeUInt32BE(size >>> 0, 8);
    b.writeUInt32BE(seq >>> 0, 12);
    b.writeUInt16BE(1, 40);
    return b;
}

export function readPacket(raw: Buffer, cmd: number, seq: number): Buffer {
    if (raw.length < 56 || raw.length > 2_000_000 ||
        raw.readUInt16BE(0) !== 11 ||
        raw.readUInt16BE(2) !== cmd ||
        raw.readUInt16BE(4) !== 56 ||
        raw.readUInt32BE(8) !== raw.length ||
        raw.readUInt32BE(12) !== (seq >>> 0)) {
        throw new PcmgrError('PCMgr envelope mismatch');
    }
    return raw.subarray(56);
}

export function nonceFor(iv: Buffer, seq: number, response: boolean): Buffer {
    const n = Buffer.from(iv);
    const offset = response ? 4 : 0;
    const cur = n.readUInt32LE(offset);
    n.writeUInt32LE((cur + seq) >>> 0, offset);
    return n;
}

export function gcmEncrypt(key: Buffer, nonce: Buffer, plain: Buffer): Buffer {
    const c: any = crypto.createCipheriv(`aes-${key.length * 8}-gcm`, key, nonce);
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

export function gcmDecrypt(key: Buffer, nonce: Buffer, sealed: Buffer): Buffer {
    // sealed = ciphertext || tag(16)
    const tag = sealed.subarray(sealed.length - 16);
    const ct = sealed.subarray(0, sealed.length - 16);
    const d: any = crypto.createDecipheriv(`aes-${key.length * 8}-gcm`, key, nonce);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
}

export function decryptPacket(raw: Buffer, key: Buffer, iv: Buffer, cmd: number, seq: number): Buffer {
    const body = readPacket(raw, cmd, seq);
    const sealed = Buffer.concat([body, raw.subarray(24, 40)]);
    const plain = gcmDecrypt(key, nonceFor(iv, seq, true), sealed);
    if (plain.length < 64 || plain.readUInt16BE(0) !== 11 ||
        plain.readUInt16BE(2) !== cmd ||
        plain.readUInt32BE(4) !== (seq >>> 0) ||
        (plain.readUInt32BE(8) !== plain.length && !(cmd === 395 && plain.readUInt32BE(8) === 64))) {
        throw new PcmgrError('PCMgr authenticated response invalid');
    }
    return plain.subarray(64);
}

/* ----------------------------- KV bootstrap ----------------------------- */

export function appendKvBlob(tag: number, v: Buffer): Buffer {
    const head = Buffer.from([tag, 14, 1]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(v.length, 0);
    return Buffer.concat([head, len, v]);
}

interface KvValue { kind: number; b: Buffer }

export function parseKv(raw: Buffer): Map<string, KvValue> {
    if (raw.length < 4) throw new PcmgrError('truncated PCMgr bootstrap');
    const count = raw.readUInt32BE(0);
    raw = raw.subarray(4);
    if (count > 64) throw new PcmgrError('oversized PCMgr bootstrap');
    const out = new Map<string, KvValue>();
    let rest = raw;
    for (let i = 0; i < count; i++) {
        if (rest.length < 2) throw new PcmgrError('truncated PCMgr bootstrap key');
        const size = rest.readUInt16BE(0);
        rest = rest.subarray(2);
        if (size < 1 || size > 128 || rest.length < size + 2) throw new PcmgrError('invalid PCMgr bootstrap key');
        let name = rest.subarray(0, size).toString('utf8');
        if (name.endsWith('\0')) name = name.slice(0, -1);
        rest = rest.subarray(size);
        const kind = rest[0];
        rest = rest.subarray(2);
        if (kind >= KV_WIDTHS.length) throw new PcmgrError('invalid PCMgr bootstrap type');
        let length = KV_WIDTHS[kind];
        if (length <= 0) {
            if (rest.length < 4) throw new PcmgrError('truncated PCMgr bootstrap length');
            const encodedLength = rest.readUInt32BE(0);
            rest = rest.subarray(4);
            if (encodedLength > rest.length) throw new PcmgrError('truncated PCMgr bootstrap value');
            length = encodedLength;
        }
        if (length > rest.length) throw new PcmgrError('truncated PCMgr bootstrap value');
        if (out.has(name)) throw new PcmgrError('duplicate PCMgr bootstrap key');
        out.set(name, { kind, b: Buffer.from(rest.subarray(0, length)) });
        rest = rest.subarray(length);
    }
    if (rest.length !== 0) throw new PcmgrError('trailing PCMgr bootstrap data');
    return out;
}

/* ----------------------------- HTTP ----------------------------- */

async function exchange(packet: Buffer, timeout = 35_000): Promise<Buffer> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const resp = await fetch(NATIVE_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: new Uint8Array(packet),
            redirect: 'manual',
            signal: controller.signal,
        });
        const buf = Buffer.from(await resp.arrayBuffer());
        if (resp.status !== 200) throw new PcmgrError(`PCMgr transport HTTP ${resp.status}`);
        if (buf.length > 2_000_000) throw new PcmgrError('PCMgr response too large');
        return buf;
    } finally {
        clearTimeout(timer);
    }
}

/* ----------------------------- Call ----------------------------- */

/**
 * 执行一次 PCMgr 业务调用。
 * @param cmd 仅允许 20138（取 buffer）/ 20042（续期）
 * @param guid 16 字节二进制设备标识
 * @param request 业务请求 protobuf
 */
export async function pcmgrCall(cmd: number, guid: Buffer, request: Buffer): Promise<Buffer> {
    if ((cmd !== 20042 && cmd !== 20138) || guid.length !== 16 || request.length > 1_000_000) {
        throw new PcmgrError('invalid PCMgr call');
    }

    const seed = crypto.randomBytes(48);
    let key = seed.subarray(0, 16);
    let iv = seed.subarray(16, 28);
    let seq = seed.readUInt32LE(28) & 0x7ffffffe;

    // 1) RSA bootstrap (command 395)
    let auth = Buffer.alloc(4);
    auth.writeUInt32BE(5, 0);
    auth = Buffer.concat([auth, appendKvBlob(1, key), appendKvBlob(2, iv)]);
    auth = Buffer.concat([auth, Buffer.from([3, 6, 1])]);
    const seqLe = Buffer.alloc(4);
    seqLe.writeUInt32LE(seq >>> 0, 0);
    auth = Buffer.concat([auth, seqLe, Buffer.from([4, 8, 1]), Buffer.alloc(8), appendKvBlob(5, guid)]);

    const der = Buffer.from(NATIVE_PUBLIC_KEY_B64, 'base64');
    const pub = crypto.createPublicKey({ key: der, format: 'der', type: 'pkcs1' });
    const encrypted = crypto.publicEncrypt(
        { key: pub, padding: crypto.constants.RSA_PKCS1_PADDING },
        auth,
    );

    const bootstrapPacket = Buffer.concat([
        packetHeader(395, seq, 56 + encrypted.length),
        encrypted,
    ]);
    const bootstrapRaw = await exchange(bootstrapPacket);
    const bootstrapPlain = decryptPacket(bootstrapRaw, key, iv, 395, seq);
    const kv = parseKv(bootstrapPlain);

    const ret = kv.get('ret');
    if (!ret || ret.b.length !== 4 || ret.b.readUInt32LE(0) !== 0) {
        throw new PcmgrError('PCMgr bootstrap rejected');
    }
    const newKey = kv.get('session_key')?.b;
    const newIv = kv.get('session_aes_iv')?.b;
    const sid = kv.get('session_id')?.b;
    if (!newKey || newKey.length !== 16 || !newIv || newIv.length !== 12 || !sid || sid.length !== 8) {
        throw new PcmgrError('PCMgr bootstrap missing session');
    }
    key = Buffer.from(newKey);
    iv = Buffer.from(newIv);
    seq = (seq + 1) >>> 0;

    // 2) 业务请求
    const head = Buffer.concat([
        pbBytes(1, guid),
        pbBytes(2, Buffer.alloc(0)),
        pbBytes(3, Buffer.from('thisisjustatestaccount')),
    ]);
    const body = Buffer.concat([
        pbInt(1, BigInt(seq)),
        pbInt(2, BigInt(cmd)),
        pbBytes(3, head),
        pbBytes(4, request),
    ]);

    const inner = Buffer.alloc(64);
    inner.writeUInt16BE(11, 0);
    inner.writeUInt16BE(cmd, 2);
    // 对齐 Go transport.go：offset4=seq, offset8=内层总长(64+body), offset12=2010
    inner.writeUInt32BE(seq >>> 0, 4);
    inner.writeUInt32BE((64 + body.length) >>> 0, 8);
    inner.writeUInt32BE(2010, 12);
    inner.writeUInt32BE(seq >>> 0, 36);
    inner.writeUInt32BE(30865, 40);
    inner.writeUInt16BE(1, 60);

    const sealed = gcmEncrypt(key, nonceFor(iv, seq, false), Buffer.concat([inner, body]));
    const outer = packetHeader(cmd, seq, 56 + sealed.length - 16);
    sid.copy(outer, 16);
    sealed.subarray(sealed.length - 16).copy(outer, 24);
    const businessPacket = Buffer.concat([outer, sealed.subarray(0, sealed.length - 16)]);

    const businessRaw = await exchange(businessPacket);

    // 服务器对业务帧响应用"自己分配的 seq"加密（包头 F12 与内层明文头 F4 一致），
    // 而不是回显请求 seq：bootstrap 阶段回显请求 seq，业务帧阶段会重新分配。
    // 因此从响应包头 F12 读出 respSeq 用于 readPacket 校验与 GCM nonce。
    // 保留请求 seq 作为回退，兼容回显请求 seq 的网关实现。
    const respSeq = businessRaw.length >= 56 ? businessRaw.readUInt32BE(12) >>> 0 : seq;
    let plain: Buffer;
    let usedSeq = respSeq;
    try {
        plain = decryptPacket(businessRaw, key, iv, cmd, respSeq);
    } catch (e1) {
        try {
            plain = decryptPacket(businessRaw, key, iv, cmd, seq);
            usedSeq = seq;
        } catch (e2) {
            throw e1;
        }
    }
    const envelope = parsePb(plain);
    const cmdField = envelope.get(2);
    const dataField = envelope.get(3);
    if (!cmdField || cmdField.n !== BigInt(cmd) || !dataField || dataField.wire !== 2) {
        throw new PcmgrError('PCMgr response command mismatch');
    }
    const response = parsePb(dataField.b);
    // 内层响应 field1 为 seq；不同网关可能回显请求 seq 或服务器分配 seq，两者都接受。
    const responseSeq = response.get(1)?.n;
    if (responseSeq !== undefined && responseSeq !== BigInt(usedSeq) && responseSeq !== BigInt(seq)) {
        throw new PcmgrError('PCMgr response sequence mismatch');
    }
    for (const n of [2, 3]) {
        const v = response.get(n);
        if (v && v.n !== 0n) {
            throw new PcmgrError(`PCMgr command ${cmd} rejected: code=${v.n}`, cmd, Number(v.n));
        }
    }
    const payload = response.get(4);
    if (!payload || payload.wire !== 2 || payload.b.length === 0) {
        throw new PcmgrError('PCMgr response missing business data');
    }
    return payload.b;
}
