import type { Request } from 'express';
import type { ActivityRouteContext } from './types';

export function mountWinterActivityRoutes({ app, ctx, withAccount, mountGet }: ActivityRouteContext): void {
    mountGet('/api/activity-center/winter', 'getWinterActivities');
    app.post('/api/activity-center/snow-village/exchange', withAccount((accountId, req: Request) =>
        ctx.provider.exchangeWinterSnowVillageGoods(accountId, req.body?.goodsId ?? req.body?.goods_id, req.body?.count)));
    app.post('/api/activity-center/snow-village/share-reward', withAccount((accountId, req: Request) =>
        ctx.provider.claimWinterSnowVillageShareReward(accountId, req.body?.action)));
    app.post('/api/activity-center/sichuan-journey/claim', withAccount(accountId =>
        ctx.provider.claimWinterSichuanJourneyTiers(accountId)));
    app.post('/api/activity-center/sichuan-journey/unlock', withAccount((accountId, req: Request) =>
        ctx.provider.unlockWinterSichuanJourneyPass(accountId, req.body?.expectedCost ?? req.body?.expected_cost)));
    // 爆单计划（2026123000）与川蜀纪行共用 growth_fund 协议
    app.post('/api/activity-center/boom-plan/claim', withAccount(accountId =>
        ctx.provider.claimWinterBoomPlanTiers(accountId)));
    app.post('/api/activity-center/boom-plan/unlock', withAccount((accountId, req: Request) =>
        ctx.provider.unlockWinterBoomPlanPass(accountId, req.body?.expectedCost ?? req.body?.expected_cost)));
}
