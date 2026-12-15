import type { NextFunction, Request, Response } from 'express';
export {};

const license = require('../../services/license');
const { createModuleLogger } = require('../../services/logger');

const guardLogger = createModuleLogger('license');

/**
 * 授权到期后的只读降级守卫。
 *
 * 规则：
 *   - 未启用授权（FARM_LICENSE_MODE != enabled）时完全不拦截。
 *   - 授权有效时完全不拦截。
 *   - 授权过期/未兑换时：
 *       · GET / HEAD 一律放行（保留查看历史数据、状态、日志的能力）
 *       · POST / PUT / DELETE / PATCH 一律拦截，返回 403 + 明确提示
 *       · 白名单路径例外：登录、授权码兑换、授权状态查询、心跳
 */
const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

/** 无论授权状态都允许的路径（相对 /api 之后的路径） */
const ALWAYS_ALLOWED = [
    '/login',
    '/logout',
    '/license/status',
    '/license/redeem',
    '/ping',
    '/game-version',
    '/auth/validate',
    '/user/me',
    '/user/change-password',
];

function isAlwaysAllowed(pathname: string): boolean {
    const normalized = pathname.replace(/^\/api/, '') || '/';
    return ALWAYS_ALLOWED.some((item) => normalized === item || normalized.startsWith(`${item}/`));
}

function createLicenseGuard() {
    return (req: Request, res: Response, next: NextFunction): void => {
        if (!license.isEnabled()) return next();

        // 只读模式之外一律放行。
        if (!license.isReadOnly()) return next();

        if (!WRITE_METHODS.has(String(req.method || 'GET').toUpperCase())) return next();
        if (isAlwaysAllowed(req.path)) return next();

        guardLogger.warn('授权已到期，拦截写操作', { method: req.method, path: req.path });
        res.status(403).json({
            ok: false,
            error: '授权已到期，农场已停止运行。请兑换新的授权码后继续使用。',
            errorCode: 'LICENSE_EXPIRED',
            license: license.getStatus(),
        });
        return;
    };
}

module.exports = { createLicenseGuard };
