/**
 * 冬日活动适配：雪乡围炉（2026122200）与川蜀纪行（2026122500）。
 * 仅使用实机抓包确认的协议字段；琼酿换万金按要求不适配。
 */
export {};

const { sendMsgAsync } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { getServerTimeSec, toNum } = require('../../utils/utils');
const { getItemById, getItemImageById } = require('../../config/gameConfig');
const { getBag, getBagItems } = require('../warehouse');

const SERVICE = 'gamepb.activitypb.ActivityService';

const SNOW_GROUP = '2026122200';
const SNOW_WISH = '2026122201';
const SNOW_SHOP = '2026122202';
const SNOW_SHARE = '2026122204';
const SICHUAN_GROUP = '2026122500';
const SICHUAN_PASS = '2026122501';
const BOOM_GROUP = '2026123000';
const BOOM_PASS = '2026123001';

/**
 * 战令（growth_fund）类活动配置。
 * 川蜀纪行与爆单计划共用同一套协议：GetGroup 取 growth_fund，Operate 76 领取档位。
 * 差异：爆单计划的解锁（Operate 75）回包为 1034003，需额外参数，暂不开放自动解锁。
 */
const GROWTH_FUND_ACTIVITIES = [
    {
        key: 'sichuanJourney',
        title: '川蜀纪行',
        groupId: SICHUAN_GROUP,
        passId: SICHUAN_PASS,
        unlockSupported: true,
    },
    {
        key: 'boomPlan',
        title: '爆单计划',
        groupId: BOOM_GROUP,
        passId: BOOM_PASS,
        // 实机抓包：Operate 75 对该活动返回 1034003（参数错误），因此不提供自动解锁。
        unlockSupported: false,
    },
] as const;

const QUERY_OPERATE = 7;
const SHOP_EXCHANGE_OPERATE = 1;
const SHARE_CLAIM_MILESTONES_OPERATE = 71;
const SHARE_CLAIM_DAILY_OPERATE = 74;
const FUND_UNLOCK_OPERATE = 75;
const FUND_CLAIM_OPERATE = 76;

const STARDUST_ITEM_ID = 1055;
const WISH_TICKET_ITEM_ID = 1056;
const DIAMOND_ITEM_ID = 1004;

let mutationTail: Promise<any> = Promise.resolve();

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

function decodeText(value: any): string {
    if (!value) return '';
    try { return Buffer.from(value).toString('utf8'); } catch { return ''; }
}

function itemDto(value: any) {
    const id = toNum(value?.item_id ?? value?.id);
    return {
        id: String(id),
        count: String(toNum(value?.count ?? value?.num)),
        name: getItemById(id)?.name || `物品 #${id}`,
        image: getItemImageById(id) || '',
    };
}

function findEntry(entry: any, id: string): any {
    if (!entry) return null;
    if (String(entry?.activity?.activity_id) === id) return entry;
    for (const child of entry.children || []) {
        const found = findEntry(child, id);
        if (found) return found;
    }
    return null;
}

async function getGroup(groupId: string) {
    const body = Buffer.from(types.GetGroupRequest.encode(types.GetGroupRequest.create({ group_id: groupId })).finish());
    const { body: replyBody } = await sendMsgAsync(SERVICE, 'GetGroup', body);
    return types.GetGroupReply.decode(replyBody).group;
}

async function queryActivity(activityId: string, operateType = QUERY_OPERATE) {
    const body = Buffer.from(types.QueryActivityRequest.encode(types.QueryActivityRequest.create({
        activity_id: activityId,
        operate_type: operateType,
    })).finish());
    const { body: replyBody } = await sendMsgAsync(SERVICE, 'Operate', body);
    const reply = types.ActivityOperateReply.decode(replyBody);
    if (String(reply.activity_id) !== activityId || toNum(reply.operate_type) !== operateType) {
        fail('WINTER_REPLY_MISMATCH', '活动回包不匹配，请刷新后重试');
    }
    return reply;
}

function serializeMutation<T>(task: () => Promise<T>): Promise<T> {
    const run = mutationTail.then(task, task);
    mutationTail = run.then(() => undefined, () => undefined);
    return run;
}

async function getBagBalances() {
    const bag = await getBag();
    return new Map<string, bigint>(getBagItems(bag).map((v: any) => [String(toNum(v.item_id ?? v.id)), BigInt(toNum(v.count))]));
}

function normalizeShop(entry: any, balances: Map<string, bigint>) {
    const goods = (entry?.catalog?.goods || []).map((g: any) => {
        const item = itemDto(g.item);
        const cost = itemDto(g.cost);
        const status = toNum(g.status);
        const balance = balances.get(cost.id) || 0n;
        return {
            goodsId: String(toNum(g.goods_id)),
            name: decodeText(g.name) || item.name,
            item,
            cost,
            status,
            sortOrder: toNum(g.sort_order),
            available: status === 1,
            affordable: status === 1 && balance >= BigInt(cost.count || '0'),
        };
    });
    return {
        activityId: SNOW_SHOP,
        currencyId: String(STARDUST_ITEM_ID),
        currencyName: '星尘',
        currencyBalance: String(balances.get(String(STARDUST_ITEM_ID)) || 0n),
        goods,
    };
}

function normalizeShareReward(entry: any) {
    const summary = entry?.share_reward?.summary;
    if (!summary) return null;
    const head = entry.activity;
    const daily = summary.daily || {};
    const pool = summary.my_pool || {};
    return {
        activityId: SNOW_SHARE,
        title: '有福同享',
        startTime: toNum(head.begin_time),
        endTime: toNum(head.end_time),
        active: toNum(head.begin_time) <= getServerTimeSec() && getServerTimeSec() < toNum(head.end_time),
        dailyClaimLimit: toNum(daily.claim_limit),
        poolClaimLimit: toNum(pool.claim_limit),
        // 雪乡有福同享的 daily.claim_limit 是“每日可领取好友礼包次数”，
        // 由分享链接触发，不是面板 daily 按钮；为避免误操作，禁用 daily 领取。
        canClaimDaily: false,
        canClaimMilestones: (summary.milestones || []).some((m: any) => toNum(m.state) === 2),
        milestones: (summary.milestones || []).map((m: any) => ({
            tierId: String(toNum(m.tier_id)),
            threshold: String(toNum(m.threshold)),
            state: toNum(m.state),
            claimable: toNum(m.state) === 2,
            claimed: toNum(m.state) === 3,
            rewards: (m.rewards || []).map((r: any) => ({ id: String(toNum(r.id)), count: String(toNum(r.count)), name: getItemById(toNum(r.id))?.name || `物品 #${toNum(r.id)}`, image: getItemImageById(toNum(r.id)) || '' })),
        })),
    };
}

function normalizeGrowthFund(entry: any, balances: Map<string, bigint>, config: typeof GROWTH_FUND_ACTIVITIES[number] = GROWTH_FUND_ACTIVITIES[0]) {
    const fund = entry?.growth_fund;
    if (!fund) return null;
    const head = entry.activity;
    const tiers = (fund.tiers || []).map((t: any) => ({
        tierId: toNum(t.tier_id),
        state: toNum(t.state),
        claimable: toNum(t.state) === 2,
        claimed: toNum(t.state) === 3,
        conditions: (t.conditions || []).map((c: any) => ({
            type: String(c.type || ''),
            current: String(toNum(c.current_value)),
            target: String(toNum(c.target_value)),
            reached: !!c.reached,
        })),
        rewards: (t.reward || []).map(itemDto),
    }));
    const costs = (fund.unlock_cost || []).map(itemDto);
    const unlockCost = costs.find(c => c.id === String(DIAMOND_ITEM_ID)) || costs[0] || null;
    return {
        activityId: config.passId,
        title: config.title,
        startTime: toNum(head.begin_time),
        endTime: toNum(head.end_time),
        active: toNum(head.begin_time) <= getServerTimeSec() && getServerTimeSec() < toNum(head.end_time),
        unlocked: !!fund.unlocked,
        unlockCost,
        unlockSupported: config.unlockSupported,
        canUnlock: config.unlockSupported && !fund.unlocked && !!unlockCost && (balances.get(unlockCost.id) || 0n) >= BigInt(unlockCost.count || '0'),
        claimableTiers: tiers.filter(t => t.claimable).map(t => t.tierId),
        tiers,
    };
}

async function getWinterActivities() {
    const [snowGroup, sichuanGroup, boomGroup, balances] = await Promise.all([
        getGroup(SNOW_GROUP),
        getGroup(SICHUAN_GROUP),
        getGroup(BOOM_GROUP),
        getBagBalances(),
    ]);
    const shopEntry = findEntry(snowGroup, SNOW_SHOP);
    const shareEntry = findEntry(snowGroup, SNOW_SHARE);
    const wishEntry = findEntry(snowGroup, SNOW_WISH);
    const passEntry = findEntry(sichuanGroup, SICHUAN_PASS);
    const boomEntry = findEntry(boomGroup, BOOM_PASS);
    return {
        serverTime: getServerTimeSec(),
        snowVillage: {
            groupId: SNOW_GROUP,
            shop: normalizeShop(shopEntry, balances),
            shareReward: normalizeShareReward(shareEntry),
            wish: wishEntry ? {
                activityId: SNOW_WISH,
                ticketBalance: String(balances.get(String(WISH_TICKET_ITEM_ID)) || 0n),
                ticketItemId: String(WISH_TICKET_ITEM_ID),
                // 祈愿（type=36）协议尚未确认，仅展示持有券数和提示，不执行自动抽奖。
                autoDrawSupported: false,
            } : null,
        },
        sichuanJourney: normalizeGrowthFund(passEntry, balances, GROWTH_FUND_ACTIVITIES[0]),
        boomPlan: normalizeGrowthFund(boomEntry, balances, GROWTH_FUND_ACTIVITIES[1]),
    };
}

async function exchangeSnowVillageGoods(goodsId: unknown, count: unknown) {
    const id = String(goodsId || '').trim();
    const num = toNum(count) || 1;
    if (!/^\d+$/.test(id) || num < 1 || num > 99) fail('WINTER_INVALID_INPUT', '商品编号或数量无效');
    return serializeMutation(async () => {
        const balances = await getBagBalances();
        const entry = findEntry(await getGroup(SNOW_GROUP), SNOW_SHOP);
        const shop = normalizeShop(entry, balances);
        const goods = shop.goods.find(g => g.goodsId === id);
        if (!goods || !goods.available) fail('WINTER_GOODS_UNAVAILABLE', '该商品当前不可兑换');
        if (!goods.affordable) fail('WINTER_INSUFFICIENT_STARDUST', '星尘余额不足，无法完成兑换');
        const request = types.ExchangeShopRequest.create({
            activity_id: SNOW_SHOP,
            operate_type: SHOP_EXCHANGE_OPERATE,
            exchange_shop_operate: { goods_id: id, count: num },
        });
        const { body: replyBody } = await sendMsgAsync(SERVICE, 'Operate', Buffer.from(types.ExchangeShopRequest.encode(request).finish()));
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (String(reply.activity_id) !== SNOW_SHOP || toNum(reply.operate_type) !== SHOP_EXCHANGE_OPERATE || !reply.data?.catalog) {
            fail('WINTER_REPLY_MISMATCH', '兑换回包不完整，请刷新确认结果，勿重复提交');
        }
        return { goodsId: id, count: num, shop: normalizeShop(reply.data, balances) };
    });
}

async function claimSnowVillageShareReward(action: string) {
    const isDaily = action === 'daily';
    const isMilestones = action === 'milestones';
    if (!isDaily && !isMilestones) fail('WINTER_INVALID_ACTION', '未知的有福同享操作');
    return serializeMutation(async () => {
        const entry = findEntry(await getGroup(SNOW_GROUP), SNOW_SHARE);
        const share = normalizeShareReward(entry);
        if (!share || !share.active) fail('WINTER_ACTIVITY_ENDED', '活动未开放或已结束');
        if (isDaily && !share.canClaimDaily) fail('WINTER_DAILY_CLAIMED', '今日奖励已领取或次数已用完');
        if (isMilestones && !share.canClaimMilestones) fail('WINTER_NOTHING_TO_CLAIM', '暂无可领取的福气值档位奖励');
        const operateType = isDaily ? SHARE_CLAIM_DAILY_OPERATE : SHARE_CLAIM_MILESTONES_OPERATE;
        const field = isDaily ? 'share_reward_claim_daily' : 'share_reward_claim_milestones';
        const body = Buffer.from(types.AutumnOperateRequest.encode({
            activity_id: SNOW_SHARE,
            operate_type: operateType,
            [field]: {},
        }).finish());
        const { body: replyBody } = await sendMsgAsync(SERVICE, 'Operate', body);
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (String(reply.activity_id) !== SNOW_SHARE || toNum(reply.operate_type) !== operateType) {
            fail('WINTER_REPLY_MISMATCH', '领取回包不匹配，请刷新确认结果');
        }
        return { action, ok: true };
    });
}

function resolveGrowthFundConfig(target: string) {
    const config = GROWTH_FUND_ACTIVITIES.find(item => item.key === target);
    if (!config) fail('WINTER_UNKNOWN_PASS', '未知的战令活动');
    return config;
}

async function claimSichuanJourneyTiers(target = 'sichuanJourney') {
    const config = resolveGrowthFundConfig(target);
    return serializeMutation(async () => {
        const balances = await getBagBalances();
        const entry = findEntry(await getGroup(config.groupId), config.passId);
        const pass = normalizeGrowthFund(entry, balances, config);
        if (!pass || !pass.active) fail('WINTER_ACTIVITY_ENDED', '活动未开放或已结束');
        if (!pass.claimableTiers.length) fail('WINTER_NOTHING_TO_CLAIM', '暂无可领取的战令奖励');
        const body = Buffer.from(types.QueryActivityRequest.encode(types.QueryActivityRequest.create({
            activity_id: config.passId,
            operate_type: FUND_CLAIM_OPERATE,
        })).finish());
        const { body: replyBody } = await sendMsgAsync(SERVICE, 'Operate', body);
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (String(reply.activity_id) !== config.passId || toNum(reply.operate_type) !== FUND_CLAIM_OPERATE || !reply.growth_fund_claim) {
            fail('WINTER_REPLY_MISMATCH', '领取回包不完整，请刷新确认结果');
        }
        return {
            claimedTierIds: (reply.growth_fund_claim.claimed_tier_ids || []).map(toNum),
            awards: (reply.growth_fund_claim.awards || []).map(itemDto),
        };
    });
}

async function unlockSichuanJourneyPass(expectedCost: unknown, target = 'sichuanJourney') {
    const config = resolveGrowthFundConfig(target);
    if (!config.unlockSupported) fail('WINTER_UNLOCK_UNSUPPORTED', '该活动的进阶战令暂不支持在面板解锁');
    return serializeMutation(async () => {
        const balances = await getBagBalances();
        const entry = findEntry(await getGroup(config.groupId), config.passId);
        const pass = normalizeGrowthFund(entry, balances, config);
        if (!pass || !pass.active) fail('WINTER_ACTIVITY_ENDED', '活动未开放或已结束');
        if (pass.unlocked) fail('WINTER_ALREADY_UNLOCKED', '进阶战令已解锁');
        const cost = pass.unlockCost;
        if (!cost || String(expectedCost) !== cost.count) fail('WINTER_COST_CONFIRM_REQUIRED', '解锁消耗确认不匹配，请刷新后重试');
        if (!pass.canUnlock) fail('WINTER_INSUFFICIENT_DIAMOND', '钻石余额不足，无法解锁进阶战令');
        const body = Buffer.from(types.QueryActivityRequest.encode(types.QueryActivityRequest.create({
            activity_id: config.passId,
            operate_type: FUND_UNLOCK_OPERATE,
        })).finish());
        const { body: replyBody } = await sendMsgAsync(SERVICE, 'Operate', body);
        const reply = types.ActivityOperateReply.decode(replyBody);
        if (String(reply.activity_id) !== config.passId || toNum(reply.operate_type) !== FUND_UNLOCK_OPERATE || !reply.growth_fund_unlock) {
            fail('WINTER_REPLY_MISMATCH', '解锁回包不完整，请刷新确认结果，勿重复提交');
        }
        return { unlocked: true, cost };
    });
}

module.exports = {
    getWinterActivities,
    exchangeSnowVillageGoods,
    claimSnowVillageShareReward,
    claimSichuanJourneyTiers,
    unlockSichuanJourneyPass,
};
