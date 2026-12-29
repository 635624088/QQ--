import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

/**
 * 2026-12-28/29 新上线活动：餐厅相聚 / 新手红包 / 开业大吉。
 * 这三个活动的领取指令未完全逆向，只提供只读查询与刷新，不提供自动领取。
 */
export function mountNewActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/new-activities', 'getNewActivities');
    app.post('/api/activity-center/restaurant-reunion/refresh', withAccount(accountId =>
        ctx.provider.refreshRestaurantReunion(accountId)));
}
