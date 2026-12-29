export {};

const { sendMsgAsync } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { toNum, log, getSystemDateKey } = require('../../utils/utils');
const share = require('../share');

let shareGiftDoneDate = '';
let shareGiftLastTryAt = 0;

async function getMallList(slotType: number = 8): Promise<any> {
    const body = types.GetMallListBySlotTypeRequest.encode(types.GetMallListBySlotTypeRequest.create({
        slot_type: slotType, is_manual_open: false, global_scene_id: 3,
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.mallpb.MallService', 'GetMallListBySlotType', body);
    return types.GetMallListBySlotTypeResponse.decode(replyBody);
}

async function purchaseGoods(goodsId: number, count: number = 1): Promise<any> {
    const body = types.PurchaseRequest.encode(types.PurchaseRequest.create({ goods_id: goodsId, count })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.mallpb.MallService', 'Purchase', body);
    const reply = types.PurchaseResponse.decode(replyBody);
    if (reply.success !== true) throw new Error('商城未确认购买成功');
    return reply;
}

async function buyBuildGoods(goodsId: number, price: number): Promise<any> {
    const body = types.BuyGoodsRequest.encode(types.BuyGoodsRequest.create({
        goods_id: goodsId, num: 1, price: Math.max(0, toNum(price)),
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.shoppb.ShopService', 'BuyGoods', body);
    return types.BuyGoodsReply.decode(replyBody);
}

async function claimDailyGift(): Promise<number> {
    try {
        const reply = await getMallList(8);
        const goods = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
        const free = goods.filter((g: any) => {
            if (!g || !toNum(g.goods_id)) return false;
            if (g.is_free !== true && toNum(g.price?.count) !== 0) return false;
            if (g.ad_only || g.share?.share_only || /分享/.test(String(g.name || ''))) return false;
            if (g.is_available === false) return false;
            const limit = g.purchase_limit;
            if (limit && toNum(limit.limit_count) > 0 && toNum(limit.bought_count) >= toNum(limit.limit_count)) return false;
            return true;
        });
        let bought = 0;
        for (const g of free) {
            try {
                await purchaseGoods(toNum(g.goods_id), 1);
                bought++;
            } catch (error: any) {
                log('餐厅', `每日礼包领取失败：${g.name || g.goods_id} ${error?.message || error}`, {
                    module: 'restaurant', event: 'restaurant_daily_gift', result: 'error', goodsId: toNum(g.goods_id),
                });
            }
        }
        if (bought > 0) {
            log('餐厅', `领取餐厅商城每日礼包 x${bought}`, {
                module: 'restaurant', event: 'restaurant_daily_gift', result: 'ok', count: bought,
            });
        }
        return bought;
    } catch (error: any) {
        log('餐厅', `读取餐厅商城失败：${error?.message || error}`, {
            module: 'restaurant', event: 'restaurant_daily_gift', result: 'error',
        });
        return 0;
    }
}


async function claimRestaurantShareGift(force: boolean = false): Promise<number> {
    const today = getSystemDateKey();
    if (!force && shareGiftDoneDate === today) return 0;
    if (!force && Date.now() - shareGiftLastTryAt < 60_000) return 0;
    shareGiftLastTryAt = Date.now();
    let claimed = 0;
    let handled = false;
    try {
        const canShare = await share.checkCanShare().catch(() => null);
        if (canShare && canShare.can_share === false) {
            log('餐厅', '餐厅分享入口标记为不可用，仍尝试上报', { module: 'restaurant', event: 'restaurant_daily_share', result: 'none' });
        }
        try {
            await share.reportShareById(204, 3001);
        } catch (error: any) {
            if (!String(error?.message || error).includes('1009001')) {
                log('餐厅', `餐厅每日分享上报失败：${error?.message || error}`, { module: 'restaurant', event: 'restaurant_daily_share', result: 'error' });
            }
        }
        try {
            const reward = await share.claimShareRewardById(204);
            const rewards = Array.isArray(reward?.rewards) ? reward.rewards : [];
            if (rewards.length) {
                claimed += rewards.length;
                handled = true;
                log('餐厅', `领取餐厅每日分享奖励 x${rewards.length}`, { module: 'restaurant', event: 'restaurant_daily_share', result: 'ok' });
            }
        } catch (error: any) {
            if (String(error?.message || error).includes('1009001')) {
                handled = true;
            } else {
                log('餐厅', `餐厅每日分享奖励领取失败：${error?.message || error}`, { module: 'restaurant', event: 'restaurant_daily_share', result: 'error' });
            }
        }
        const reply = await getMallList(8);
        const goods = Array.isArray(reply?.goods_list) ? reply.goods_list : [];
        const shareGoods = goods.filter((g: any) => {
            if (!g || !toNum(g.goods_id) || g.is_owned) return false;
            if (!g.share?.share_only || toNum(g.share?.share_status) !== 2) return false;
            const limit = g.purchase_limit;
            if (limit && toNum(limit.limit_count) > 0 && toNum(limit.bought_count) >= toNum(limit.limit_count)) return false;
            return g.is_available !== false;
        });
        for (const g of shareGoods) {
            try {
                await purchaseGoods(toNum(g.goods_id), 1);
                claimed++;
                log('餐厅', `领取分享礼包：${g.name || g.goods_id}`, { module: 'restaurant', event: 'restaurant_daily_share', result: 'ok', goodsId: toNum(g.goods_id) });
            } catch (error: any) {
                log('餐厅', `分享礼包领取失败：${g.name || g.goods_id} ${error?.message || error}`, { module: 'restaurant', event: 'restaurant_daily_share', result: 'error', goodsId: toNum(g.goods_id) });
            }
        }
        if (claimed > 0 || handled) shareGiftDoneDate = today;
        return claimed;
    } catch (error: any) {
        log('餐厅', `餐厅每日分享礼包失败：${error?.message || error}`, { module: 'restaurant', event: 'restaurant_daily_share', result: 'error' });
        return 0;
    }
}

module.exports = { getMallList, purchaseGoods, buyBuildGoods, claimDailyGift, claimRestaurantShareGift };
