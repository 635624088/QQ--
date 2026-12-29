import type { Application, Request, Response } from 'express';
import type { AdminContext } from './context';
export {};

const { getAccId } = require('./middleware');

const ERROR_MESSAGES: Record<string, string> = {
    RESTAURANT_LOCKED: '餐厅尚未解锁，请先在游戏中开启餐厅',
    INVALID_ACTION: '未知的餐厅操作',
    INVALID_PAGE: '未知的餐厅页面',
};

function friendlyError(error: any): { code: string; message: string } {
    const raw = String(error?.message || error || '操作失败');
    const code = String(error?.code || raw.match(/\bcode=(\d+)\b/)?.[1] || 'RESTAURANT_OPERATION_FAILED');
    if (ERROR_MESSAGES[code]) return { code, message: ERROR_MESSAGES[code] };
    const protocolMessage = String(error?.errorMessage || '').trim() || raw.match(/\bcode=\d+\b(.*)$/)?.[1]?.trim();
    if (protocolMessage) return { code, message: protocolMessage };
    if (raw.includes('账号未运行') || raw.includes('账号已离线') || raw.includes('连接未打开') || raw.includes('账号尚未登录')) return { code: 'ACCOUNT_OFFLINE', message: '当前账号尚未运行，请启动账号后重试' };
    if (raw.includes('请求超时') || raw === 'API Timeout') return { code: 'RESTAURANT_TIMEOUT', message: '游戏服务响应超时，请稍后重试' };
    return { code, message: raw || '操作失败，请刷新后重试' };
}

function mountRestaurantRoutes(app: Application, ctx: AdminContext): void {
    const withAccount = (handler: (accountId: string, req: Request) => Promise<any>) => async (req: Request, res: Response) => {
        const accountId = getAccId(ctx, req);
        if (!accountId) return res.status(400).json({ ok: false, error: 'Missing x-account-id' });
        try {
            const data = await handler(accountId, req);
            return res.json({ ok: true, data });
        } catch (error: any) {
            const result = friendlyError(error);
            return res.json({ ok: false, error: result.message, errorMessage: result.message, errorCode: result.code });
        }
    };

    app.get('/api/restaurant/page', withAccount((accountId: string, req: Request) => (
        ctx.provider.getRestaurantPage(accountId, String(req.query.page || 'overview'))
    )));
    app.post('/api/restaurant/action', withAccount((accountId: string, req: Request) => (
        ctx.provider.operateRestaurant(accountId, String(req.body?.action || ''), req.body?.input || {})
    )));
    app.post('/api/restaurant/events/claim', withAccount((accountId: string) => (
        ctx.provider.claimRestaurantEvents(accountId)
    )));
}

module.exports = { mountRestaurantRoutes };
