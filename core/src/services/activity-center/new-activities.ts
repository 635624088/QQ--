/**
 * 2026-12-28/29 新上线活动适配：餐厅相聚（2026122901）、新手红包（2026123101）、开业大吉（2026122801）。
 *
 * 协议结论（实机 wire 层逆向 + Operate 扫描确认）：
 *
 * 餐厅相聚 2026122901
 *   - GetGroup 2026122900，活动体挂在 children[0] 顶层 field 131
 *   - Operate 7 / 111 / 113 → 查询（回包 data 带 children + activity）
 *   - Operate 110 / 112 → 领取（无满足档位时服务端报 1034190「没有可领取的档位」）
 *
 * 新手红包 2026123101 / 开业大吉 2026122801
 *   - GetGroup 2026123100 / 2026122800，活动体挂在 children[0] 顶层 field 124
 *   - Operate 1..200 全部返回 1034004「活动参数错误」，未找到可用的查询/领取指令
 *   → 因此这两个活动只做「静态档位说明」展示，不展示个人进度、不做自动领取，
 *     避免出现假数据或误操作。
 */
export {};

const { sendMsgAsync } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { getServerTimeSec, toNum } = require('../../utils/utils');
const { getItemById, getItemImageById } = require('../../config/gameConfig');

const SERVICE = 'gamepb.activitypb.ActivityService';

const REUNION_GROUP = '2026122900';
const REUNION_ACTIVITY = '2026122901';
const NEWCOMER_GROUP = '2026123100';
const NEWCOMER_ACTIVITY = '2026123101';
const OPENING_GROUP = '2026122800';
const OPENING_ACTIVITY = '2026122801';

/** 通用查询指令（与雪乡围炉等一致）。 */
const QUERY_OPERATE = 7;
/** 餐厅相聚的领取指令（另一条等价指令 112 保留为备用）。 */
const REUNION_CLAIM_OPERATE = 110;

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

function decodeText(value: any): string {
    if (!value) return '';
    try {
        return Buffer.from(value).toString('utf8');
    }
    catch {
        return '';
    }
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

async function operate(activityId: string, operateType: number) {
    const body = Buffer.from(types.QueryActivityRequest.encode(types.QueryActivityRequest.create({
        activity_id: activityId,
        operate_type: operateType,
    })).finish());
    const { body: replyBody } = await sendMsgAsync(SERVICE, 'Operate', body);
    const reply = types.ActivityOperateReply.decode(replyBody);
    if (String(reply.activity_id) !== activityId || toNum(reply.operate_type) !== operateType) {
        fail('NEWACT_REPLY_MISMATCH', '活动回包不匹配，请刷新后重试');
    }
    return reply;
}

function activityWindow(entry: any) {
    const head = entry?.activity || {};
    const begin = toNum(head.begin_time);
    const end = toNum(head.end_time);
    const now = getServerTimeSec();
    return {
        startTime: begin,
        endTime: end,
        active: begin > 0 && begin <= now && now < end,
    };
}

/**
 * 餐厅相聚：field 131 的档位列表。
 * 每档：1=餐厅 id、2=序号、3=奖励、4=全服目标、5=全服时长、6=附加条件。
 */
function normalizeReunion(entry: any) {
    const body = entry?.invite_gift;
    if (!body) return null;
    const window = activityWindow(entry);
    const tiers = (body.tiers || []).map((t: any) => ({
        restaurantId: String(toNum(t.tier_id)),
        seq: toNum(t.tier_id),
        reward: itemDto(t.reward),
        globalTarget: toNum(t.required_invites),
        globalDuration: 0,
        isGlobal: toNum(t.required_invites) > 0,
    }));
    return {
        activityId: REUNION_ACTIVITY,
        title: '餐厅相聚',
        ...window,
        tiers,
        // Operate 110/112 是领取指令，条件未达成时服务端报 1034190。
        // 这里不猜领取参数，因此不提供自动领取按钮，只展示奖励档位。
        claimSupported: false,
        claimNote: '餐厅相聚的领取指令需要额外参数，暂不支持在面板一键领取',
    };
}

/**
 * 新手红包 / 开业大吉：field 124 的成就档位 + 阶梯档位。
 * Operate 1..200 无有效指令，只有静态配置，没有个人进度。
 */
function normalizeSignIn(entry: any, activityId: string, title: string) {
    const body = entry?.task;
    if (!body) return null;
    const window = activityWindow(entry);
    const achievements = (body.tasks || []).map((t: any) => ({
        tierId: toNum(t.task_id),
        conditionType: String(toNum(t.status)),
        conditionValue: String(toNum(t.target)),
        conditionText: typeof t.desc === 'string' ? t.desc : decodeText(t.desc),
        rewardType: 0,
        rewardGroup: toNum(t.unlock_day),
        reward: itemDto(Array.isArray(t.reward) ? t.reward[0] : t.reward),
    }));
    const ladders = (body.tiers || []).map((t: any) => ({
        tierId: toNum(t.tier_id),
        threshold: String(toNum(t.threshold)),
        reward: itemDto(Array.isArray(t.reward) ? t.reward[0] : t.reward),
    }));
    return {
        activityId,
        title,
        ...window,
        achievements,
        ladders,
        // 实机扫描：Operate 1..200 全部 1034004，指令码未定位。
        progressSupported: false,
        claimSupported: false,
        note: '该活动的领取指令尚未定位，目前只展示奖励档位，不展示个人进度、也不支持领取',
    };
}

async function getNewActivities() {
    const [reunionGroup, newcomerGroup, openingGroup] = await Promise.all([
        getGroup(REUNION_GROUP),
        getGroup(NEWCOMER_GROUP),
        getGroup(OPENING_GROUP),
    ]);
    return {
        serverTime: getServerTimeSec(),
        reunion: normalizeReunion(findEntry(reunionGroup, REUNION_ACTIVITY)),
        newcomer: normalizeSignIn(findEntry(newcomerGroup, NEWCOMER_ACTIVITY), NEWCOMER_ACTIVITY, '新手红包'),
        opening: normalizeSignIn(findEntry(openingGroup, OPENING_ACTIVITY), OPENING_ACTIVITY, '开业大吉'),
    };
}

/**
 * 餐厅相聚的「刷新进度」。
 * Operate 7 是查询型指令，不会改数据；用它拉一次最新的活动体。
 */
async function refreshReunion() {
    const reply = await operate(REUNION_ACTIVITY, QUERY_OPERATE);
    const data = reply.data || {};
    const merged = normalizeReunion({ activity: data.activity, invite_gift: data.invite_gift });
    return merged || normalizeReunion(findEntry(await getGroup(REUNION_GROUP), REUNION_ACTIVITY));
}

module.exports = {
    getNewActivities,
    refreshReunion,
    REUNION_ACTIVITY,
    NEWCOMER_ACTIVITY,
    OPENING_ACTIVITY,
};
