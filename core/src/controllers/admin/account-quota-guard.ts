import type { NextFunction, Request, Response } from 'express';
export {};

/**
 * 租户农场账号数量配额守卫
 *
 * 规则：
 *   - 主实例（FARM_LICENSE_MODE != enabled）不限制账号数量。
 *   - 授权有效时，按兑换码签名载荷里的 max 字段限制（默认 3 个）。
 *   - 只拦截「新增账号」；重新登录、编辑备注、删除账号不受影响。
 *   - 超限时返回 403 + ACCOUNT_LIMIT_REACHED，前端据此提示用户联系发行方开通。
 *
 * 注意：配额来源是签名载荷，租户改自己的 license.json 无法绕过 ——
 * loadRecord() 每次都会重新验签，只认签名里的 max。
 */

const license = require('../../services/license');
const { createModuleLogger } = require('../../services/logger');

const guardLogger = createModuleLogger('license');

/**
 * 统计当前已有的农场账号数量。
 * 优先用运行时 provider，失败再回落到持久化存储。
 */
function countAccounts(ctx: any): number {
    try {
        if (ctx && ctx.provider && typeof ctx.provider.getAccounts === 'function') {
            const data = ctx.provider.getAccounts();
            if (Array.isArray(data?.accounts)) return data.accounts.length;
        }
    } catch {
        // 回落到持久化存储。
    }
    try {
        const store = require('../../models/store');
        const data = store.getAccounts ? store.getAccounts() : { accounts: [] };
        return Array.isArray(data?.accounts) ? data.accounts.length : 0;
    } catch {
        return 0;
    }
}

/**
 * 判断这次请求是不是「新增账号」。
 *
 * POST /api/accounts 同时承担三种语义：
 *   1. 新增账号        —— 需要占用配额
 *   2. 编辑已有账号    —— 不占用配额
 *   3. 通过备注重新登录 —— 不占用配额（同一个账号换 code）
 *
 * 这里复用 account-routes.ts 里的判定逻辑：带 id 的算更新；
 * 不带 id 但备注与已有账号重名的，也算重新登录，不占配额。
 */
function isNewAccount(ctx: any, body: any, requestedName: string): boolean {
    if (body && body.id) return false;

    try {
        const accounts = countAccounts(ctx) > 0 ? (ctx.provider.getAccounts().accounts || []) : [];
        if (requestedName) {
            const matched = accounts.find(
                (account: any) => String(account.name || '').trim() === requestedName
            );
            if (matched) return false;
        }
    } catch {
        // 判定失败时按新增处理（保守：宁可拦住，也不要超发）。
    }
    return true;
}

/**
 * 创建账号配额守卫中间件。
 * 只挂在 POST /api/accounts 上。
 */
function createAccountQuotaGuard(ctx: any) {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!license.isEnabled()) return next();

        const maxAccounts = license.getMaxAccounts();
        // 0 表示不限制。
        if (!maxAccounts || maxAccounts <= 0) return next();

        const body = (req.body && typeof req.body === 'object') ? req.body : {};
        const requestedName = typeof body.name === 'string' ? body.name.trim() : '';

        if (!isNewAccount(ctx, body, requestedName)) return next();

        const current = countAccounts(ctx);
        if (current < maxAccounts) return next();

        guardLogger.warn('账号数量达到配额上限', {
            current,
            maxAccounts,
            name: requestedName,
        });
        res.status(403).json({
            ok: false,
            error: `当前授权最多允许登录 ${maxAccounts} 个农场账号，已达上限。如需增加请联系发行方开通权限。`,
            errorCode: 'ACCOUNT_LIMIT_REACHED',
            maxAccounts,
            currentAccounts: current,
            license: license.getStatus(),
        });
        return;
    };
}

module.exports = { createAccountQuotaGuard };
