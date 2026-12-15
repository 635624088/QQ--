#!/usr/bin/env node
/**
 * 授权码签发工具（仅发行方使用，请勿打进镜像或放进租户实例）
 *
 * 该脚本完全自包含，只依赖 node 内置 crypto，不依赖任何构建产物，
 * 因此可以直接在服务器上用 node 运行。
 *
 * 用法：
 *   node license-issuer.js init                          生成一对新密钥（首次使用）
 *   node license-issuer.js issue --days 30               签发 30 天有效期的兑换码
 *   node license-issuer.js issue --until 2027-01-31      签发到指定日期的兑换码
 *   node license-issuer.js issue --days 7 --sub "张三"   签发并标注使用者
 *   node license-issuer.js status                         查看公钥
 *
 * 环境变量：
 *   FARM_LICENSE_KEY_FILE  指定私钥文件路径（默认 ./license-private.pem）
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CODE_PREFIX = 'FARM';
const B32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32Encode(buf) {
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

// 解码用倍增法累积，避免 JS 32 位位运算在长载荷下溢出。
function base32Decode(text) {
    const bytes = [];
    let acc = 0;
    let value = 0;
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

function parseArgs(argv) {
    const args = { _: [] };
    for (let i = 0; i < argv.length; i += 1) {
        const item = argv[i];
        if (item.startsWith('--')) {
            const key = item.slice(2);
            const next = argv[i + 1];
            if (!next || next.startsWith('--')) {
                args[key] = true;
            } else {
                args[key] = next;
                i += 1;
            }
        } else {
            args._.push(item);
        }
    }
    return args;
}

function resolveKeyFile(args) {
    const fromEnv = String(process.env.FARM_LICENSE_KEY_FILE || '').trim();
    if (fromEnv) return path.resolve(fromEnv);
    const explicit = String(args.key || '').trim();
    if (explicit) return path.resolve(explicit);
    return path.resolve(process.cwd(), 'license-private.pem');
}

function issueCode(privateKeyPem, options) {
    const days = Math.max(0, Math.floor(Number(options.days) || 0));
    let exp = Number(options.expiresAt) || 0;
    if (!exp) {
        if (!days) throw new Error('必须提供 --days 或 --until');
        exp = Date.now() + days * 24 * 60 * 60 * 1000;
    }
    if (exp <= Date.now()) throw new Error('到期时间必须晚于当前时间');
    return { code: buildCode(privateKeyPem, { days, exp, subject: options.subject, maxAccounts: options.maxAccounts }), expires: exp };
}

function buildCode(privateKeyPem, options) {
    const days = options.days || 0;
    const exp = options.exp;
    // 账号配额：不传则默认 3；传 0 表示不限制。
    const rawMax = Number(options.maxAccounts);
    const max = Number.isFinite(rawMax) && rawMax >= 0 ? Math.floor(rawMax) : 3;
    const payload = {
        iat: Date.now(),
        exp,
        days: days || undefined,
        sub: options.subject ? String(options.subject).trim() : undefined,
        max,
    };
    const payloadBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const key = crypto.createPrivateKey(privateKeyPem);
    const signature = crypto.sign(null, payloadBuf, key);
    return `${CODE_PREFIX}-${base32Encode(payloadBuf)}-${base32Encode(signature)}`;
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const command = String(args._[0] || 'help').toLowerCase();
    const keyFile = resolveKeyFile(args);

    if (command === 'init') {
        if (fs.existsSync(keyFile) && !args.force) {
            console.error(`私钥已存在: ${keyFile}（如需覆盖请加 --force）`);
            process.exit(1);
        }
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
        const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
        const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

        fs.mkdirSync(path.dirname(keyFile), { recursive: true });
        fs.writeFileSync(keyFile, privateKeyPem, { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(keyFile, 0o600); } catch { /* Windows 忽略 */ }

        const pubFile = path.join(path.dirname(keyFile), 'license-public.base64');
        fs.writeFileSync(pubFile, publicKeyBase64, 'utf8');

        console.log('密钥对已生成');
        console.log(`私钥（务必备份，勿外传）: ${keyFile}`);
        console.log(`公钥（放进租户实例）    : ${pubFile}`);
        console.log(`公钥内容: ${publicKeyBase64}`);
        return;
    }

    if (command === 'issue') {
        if (!fs.existsSync(keyFile)) {
            console.error(`找不到私钥: ${keyFile}（先执行 init）`);
            process.exit(1);
        }
        let expiresAt = 0;
        if (args.until) {
            const parsed = Date.parse(String(args.until));
            if (!Number.isFinite(parsed)) {
                console.error('--until 日期格式无法解析，建议用 2027-01-31');
                process.exit(1);
            }
            expiresAt = parsed;
        }
        const days = args.days ? Number(args.days) : 0;
        // 参数名兼容两种写法：--max-accounts（带连字符）与 --maxAccounts（驼峰）。
        // parseArgs 会把 --max-accounts 解析成键 'max-accounts'，
        // 只读 args.maxAccounts 会导致配额参数被静默忽略（退回默认 3）。
        const rawMax = args.maxAccounts !== undefined ? args.maxAccounts : args['max-accounts'];
        const maxAccounts = rawMax !== undefined ? Number(rawMax) : undefined;
        const pem = fs.readFileSync(keyFile, 'utf8');
        const { code, expires } = issueCode(pem, {
            days: days || undefined,
            expiresAt: expiresAt || undefined,
            subject: args.sub ? String(args.sub) : undefined,
            maxAccounts: Number.isFinite(maxAccounts) ? maxAccounts : undefined,
        });

        // 自校验：用公钥验签 + 解码回载荷，确认发出的码一定能被租户实例正确解析。
        const pubPem = fs.readFileSync(path.join(path.dirname(keyFile), 'license-public.base64'), 'utf8').trim();
        const pubKey = crypto.createPublicKey({
            key: Buffer.from(pubPem, 'base64'),
            format: 'der',
            type: 'spki',
        });
        const payloadBuf = base32Decode(code.split('-')[1]);
        const signature = base32Decode(code.split('-').slice(2).join('-'));
        if (!crypto.verify(null, payloadBuf, pubKey, signature)) {
            throw new Error('自校验失败：签名无法通过公钥验证');
        }
        const decoded = JSON.parse(payloadBuf.toString('utf8'));
        if (decoded.exp !== expires) {
            throw new Error(`自校验失败：载荷解码不一致 (${decoded.exp} != ${expires})`);
        }

        console.log('--------------------------------------------------');
        console.log('兑换码:');
        console.log(code);
        console.log('--------------------------------------------------');
        console.log(`到期时间: ${new Date(expires).toLocaleString('zh-CN')}`);
        console.log(`有效天数: ${days || '-'} 天`);
        console.log(`备注    : ${args.sub || '-'}`);
        console.log(`账号上限: ${decoded.max === 0 ? '不限制' : decoded.max} 个`);
        console.log(`到期时间戳: ${expires}`);
        return;
    }

    if (command === 'status') {
        const pubFile = path.join(path.dirname(keyFile), 'license-public.base64');
        console.log(`私钥路径  : ${keyFile}`);
        console.log(`私钥存在  : ${fs.existsSync(keyFile) ? '是' : '否'}`);
        console.log(`公钥文件  : ${pubFile}`);
        if (fs.existsSync(pubFile)) {
            console.log(`公钥内容  : ${fs.readFileSync(pubFile, 'utf8').trim()}`);
        }
        return;
    }

    console.log('用法:');
    console.log('  node license-issuer.js init [--force]');
    console.log('  node license-issuer.js issue --days <天数> [--sub <备注>] [--max-accounts <数量>]');
    console.log('  node license-issuer.js issue --until <YYYY-MM-DD>');
    console.log('  node license-issuer.js status');
    console.log('');
    console.log('  --max-accounts: 允许登录的农场账号数量上限，默认 3，传 0 表示不限制。');
}

main();
