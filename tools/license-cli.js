#!/usr/bin/env node
/**
 * 授权码签发工具（仅发行方使用）
 *
 * 私钥文件默认位于 FARM_LICENSE_KEY_FILE 或 ./license-private.pem。
 * 该私钥只应保存在管理员自己的机器上，绝不能打进镜像或放进租户实例。
 *
 * 用法：
 *   node tools/license-cli.js init                      生成一对新密钥（首次使用）
 *   node tools/license-cli.js issue --days 30           签发 30 天有效期的兑换码
 *   node tools/license-cli.js issue --until 2027-01-31 签发到指定日期的兑换码
 *   node tools/license-cli.js issue --days 7 --sub "张三"  签发并标注使用者
 *   node tools/license-cli.js status                     查看当前公钥信息
 */
export {};

const fs = require('node:fs');
const path = require('node:path');

const license = require('../dist/services/license');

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

function main() {
    const args = parseArgs(process.argv.slice(2));
    const command = String(args._[0] || 'help').toLowerCase();
    const keyFile = resolveKeyFile(args);

    if (command === 'init') {
        const target = keyFile;
        if (fs.existsSync(target) && !args.force) {
            console.error(`私钥已存在: ${target}（如需覆盖请加 --force）`);
            process.exit(1);
        }
        const pair = license.generateKeyPair();
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, pair.privateKeyPem, { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(target, 0o600); } catch { /* Windows 忽略 */ }
        const pubFile = path.join(path.dirname(target), 'license-public.base64');
        fs.writeFileSync(pubFile, pair.publicKeyBase64, 'utf8');
        console.log('密钥对已生成');
        console.log(`私钥（务必备份，勿外传）: ${target}`);
        console.log(`公钥（放进租户实例）: ${pubFile}`);
        console.log(`公钥内容: ${pair.publicKeyBase64}`);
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
        const code = license.issueCodeFromKeyFile(keyFile, {
            days: days || undefined,
            expiresAt: expiresAt || undefined,
            subject: args.sub ? String(args.sub) : undefined,
        });
        const payload = license.verifyCode(code);
        console.log('--------------------------------------------------');
        console.log('兑换码:');
        console.log(code);
        console.log('--------------------------------------------------');
        console.log(`到期时间: ${new Date(payload.exp).toLocaleString('zh-CN')}`);
        console.log(`有效天数: ${payload.days || '-'} 天`);
        console.log(`备注    : ${payload.sub || '-'}`);
        return;
    }

    if (command === 'status') {
        console.log(`私钥路径: ${keyFile}`);
        console.log(`私钥存在: ${fs.existsSync(keyFile) ? '是' : '否'}`);
        if (fs.existsSync(keyFile)) {
            console.log(`公钥(base64): ${license.generateKeyPair
                ? require('node:crypto').createPublicKey(fs.readFileSync(keyFile, 'utf8'))
                    .export({ format: 'der', type: 'spki' }).toString('base64')
                : ''}`);
        }
        return;
    }

    console.log('用法:');
    console.log('  node tools/license-cli.js init [--force]');
    console.log('  node tools/license-cli.js issue --days <天数> [--sub <备注>]');
    console.log('  node tools/license-cli.js issue --until <YYYY-MM-DD>');
    console.log('  node tools/license-cli.js status');
}

main();
