import config from '../activity-data/muge-20261117.json';

export {};

const { sendMsgAsync } = require('../utils/network');
const { types } = require('../utils/proto');
const { getServerTimeSec, toNum } = require('../utils/utils');
const { getItemById, getItemImageById } = require('../config/gameConfig');
const { util } = require('protobufjs');

const SERVICE = 'gamepb.activitypb.ActivityService';
/**
 * 牧歌初启共两期。
 *
 * 【协议实测结论 · 2026-12-29】
 * 牧歌的数据不随 ActivityService.List 的 activities 下发：List 在任何 game_scene_id 下
 * 都只会返回雪乡围炉 / 川蜀纪行 / 餐厅相聚 / 新手红包 / 开业大吉 / 爆单计划，
 * 牧歌初启只出现在 activity_windows（时间目录）里。
 * 真正的活动内容要用 ActivityService.GetGroup 单独取，而 GetGroup 对牧歌组只返回
 * 「外壳」：ActivityContent（含 extra = 游戏侧 UI 配置 JSON），children 为空，
 * 回包里不含 MugeActivity 的 task/invite_friend/global_count/survey 任何一个字段。
 * 对牧歌 id 发 Operate（cmd 80~89）一律返回 code=1034001「活动未开始」，
 * 一期（2026111700，已于 11-30 结束）同样如此。
 *
 * 因此这里的实现只如实呈现服务端能给出的东西：活动是否存在、起止时间、UI 配置 uid、
 * 活动说明原文；任务 / 档位 / 人格等进度在服务端没有下发时返回 null，不做任何编造。
 */
const PHASES = {
    muge: {
        groupId: '2026111700',
        title: '牧歌初启',
        // 一期四个模块：兴牧庆典 / 牧友同行 / 成长手册 / 牧场人格
        ids: { celebration: '2026111702', friends: '2026111703', handbook: '2026111704', personality: '2026111705' },
        full: true,
    },
    muge2: {
        groupId: '2026122600',
        title: '牧歌初启 · 第二期',
        // 二期只剩成长手册
        ids: { handbook: '2026122601' },
        full: false,
    },
} as const;
const OPERATIONS = {
    claimCelebration: { id: '2026111702', cmd: 85, field: 'global_count_claim_tier' },
    claimFriends: { id: '2026111703', cmd: 84, field: 'invite_friend_tier_claim' },
    claimTask: { id: '2026111704', cmd: 82, field: 'task_claim' },
    claimHandbook: { id: '2026111704', cmd: 83, field: 'task_tier_claim' },
    saveAnswers: { id: '2026111705', cmd: 86, field: 'survey_save_progress' },
    settle: { id: '2026111705', cmd: 87, field: 'survey_settle' },
    claimShare: { id: '2026111705', cmd: 89, field: 'survey_claim_share_reward' },
} as const;
let mutationTail: Promise<any> = Promise.resolve();

function fail(code: string, message: string): never {
    throw Object.assign(new Error(message), { code });
}

function itemDto(item: any): any {
    const id = toNum(item.id);
    return { id, count: toNum(item.count), name: getItemById(id)?.name || `物品 #${id}`, image: getItemImageById(id) };
}

function tierDto(tier: any): any {
    return { id: String(tier.tier_id), threshold: toNum(tier.threshold), status: tier.status, rewards: tier.reward.map(itemDto) };
}

function answersDto(answers: Record<string, any>): Record<string, number> {
    return Object.fromEntries(Object.entries(answers).map(([key, value]) => [
        /^\d+$/.test(key) ? key : util.longFromHash(key).toString(), toNum(value),
    ]));
}

/**
 * 取一个活动组。GetGroup 是唯一能拿到牧歌活动的入口。
 * 返回 null 表示服务端没有这个活动（例如 id 不存在或该活动当前未开放）。
 */
async function fetchGroup(groupId: string): Promise<any | null> {
    const body = types.GetGroupRequest.encode(types.GetGroupRequest.create({ group_id: groupId })).finish();
    let replyBody: Buffer;
    try {
        const { body: rb } = await sendMsgAsync(SERVICE, 'GetGroup', body);
        replyBody = rb;
    }
    catch (cause: any) {
        // 1034001「活动未开始」是服务端对不可用活动的通用回应，不当作致命错误。
        const code = toNum(cause?.code ?? cause?.errCode ?? 0);
        if (code === 1034001)
            return null;
        throw cause;
    }
    const group = types.GetGroupReply.decode(replyBody).group;
    if (!group?.activity)
        return null;
    return group;
}

/** 解析 extra 里的 UI 配置：uid + 活动说明原文。 */
function parseExtra(group: any): { uid: string, rules: string[] } {
    const raw = group.activity.extra ? Buffer.from(group.activity.extra).toString('utf8') : '';
    if (!raw)
        return { uid: '', rules: [] };
    let parsed: any = null;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return { uid: '', rules: [raw] };
    }
    const tips = Array.isArray(parsed?.tips?.txt) ? parsed.tips.txt.map(String) : [];
    return { uid: String(parsed?.uid || ''), rules: tips.length ? tips : [raw] };
}

async function getMugeActivity(phase: string = 'muge') {
    const spec = PHASES[phase as keyof typeof PHASES] || PHASES.muge;
    const group = await fetchGroup(spec.groupId);
    if (!group)
        fail('MUGE_UNAVAILABLE', '牧歌初启活动当前不可用，请稍后再试');
    const { uid, rules } = parseExtra(group);
    const now = getServerTimeSec() * 1000;
    const startTime = toNum(group.activity.begin_time) * 1000;
    // 牧歌的结束时间是服务端填的远期占位值（end_time 可为负数哨兵），按长期活动处理。
    const rawEnd = toNum(group.activity.end_time);
    const endTime = rawEnd > 0 ? rawEnd * 1000 : 0;
    const active = toNum(group.activity.field_20) === 1 && endTime > 0 && now >= startTime && now < endTime;
    return {
        activityId: spec.groupId,
        phase,
        title: spec.title,
        uid,
        serverTime: now,
        startTime,
        endTime,
        active,
        rules,
        // 服务端当前未下发牧歌的进度数据（见文件头实测结论），一律返回 null 而不是空对象，
        // 前端据此展示「暂无进度」而不是渲染出一个空的、看起来像 0 进度的样子。
        celebration: null,
        friends: null,
        handbook: null,
        personality: null,
        questions: spec.full ? config.questions : [],
    };
}

async function perform(action: string, input: any, phase: string = 'muge') {
    const spec = PHASES[phase as keyof typeof PHASES] || PHASES.muge;
    const operation = Object.hasOwn(OPERATIONS, action) ? OPERATIONS[action as keyof typeof OPERATIONS] : null;
    if (!operation) fail('INVALID_MUGE_ACTION', '未知的牧歌初启操作');
    if (phase === 'muge2') fail('INVALID_MUGE_ACTION', '第二期活动暂不支持该操作');
    const state = await getMugeActivity(phase);
    if (!state.active) fail('MUGE_ENDED', '牧歌初启尚未开始或已经结束');
    // 服务端没有下发进度数据，任何领取/作答都无法确认结果，直接拦住，避免出现「点了没反应」。
    if (!spec.full) fail('MUGE_UNAVAILABLE', '牧歌初启进度暂不可用');
    let params: any = {};
    if (action === 'claimCelebration' || action === 'claimFriends' || action === 'claimHandbook') {
        const section = action === 'claimCelebration' ? state.celebration : action === 'claimFriends' ? state.friends : state.handbook;
        if (!section?.tiers.some((tier: any) => tier.status === 2)) fail('MUGE_NOT_CLAIMABLE', '当前没有可领取的档位奖励');
        params = { tier_id: 0 };
    }
    else if (action === 'claimTask') {
        if (!state.handbook?.tasks.some((task: any) => task.status === 2)) fail('MUGE_NOT_CLAIMABLE', '任务未完成或奖励已领取');
        params = { task_id: 0 };
    }
    else {
        if (!state.personality) fail('MUGE_UNAVAILABLE', '牧场人格数据暂不可用');
        if (action === 'saveAnswers') {
            if (!input.answers || typeof input.answers !== 'object' || Array.isArray(input.answers)) fail('INVALID_MUGE_ANSWERS', '请选择题目答案');
            if (input.clear !== undefined && typeof input.clear !== 'boolean') fail('INVALID_MUGE_ANSWERS', '重答标记无效');
            if (input.clear === true && Object.keys(input.answers).length) fail('INVALID_MUGE_ANSWERS', '清空进度和保存答案需要分开提交，请刷新页面重新测试');
            if (input.clear !== true && !Object.keys(input.answers).length) fail('INVALID_MUGE_ANSWERS', '请选择题目答案');
            for (const [questionId, value] of Object.entries(input.answers)) {
                const question = config.questions.find(v => String(v.id) === questionId);
                if (!question?.options.some(option => option.value === value)) fail('INVALID_MUGE_ANSWERS', '题目或答案无效');
            }
            params = { answers: input.answers, clear: input.clear === true };
        }
        else if (action === 'settle') {
            if (!config.questions.every(q => q.options.some(o => o.value === state.personality.answers[String(q.id)]))) fail('MUGE_ANSWERS_INCOMPLETE', '请先完成全部题目');
        }
        else if (!state.personality.personalityId || state.personality.shareRewardClaimed) {
            fail('MUGE_NOT_CLAIMABLE', '请先完成人格测试，首次分享奖励仅可领取一次');
        }
    }
    const body = types.MugeOperateRequest.encode({ id: operation.id, cmd: operation.cmd, [operation.field]: params }).finish();
    const response = await sendMsgAsync(SERVICE, 'Operate', body);
    const reply = types.MugeOperateReply.decode(response.body);
    if (String(reply.id) !== operation.id || toNum(reply.cmd) !== operation.cmd || !reply[operation.field] || String(reply.activity?.head?.id) !== operation.id) {
        fail('MUGE_RESULT_UNKNOWN', '操作回包未能确认，请刷新核对，勿重复提交');
    }
    const result = reply[operation.field];
    if ((['claimTask', 'claimHandbook', 'claimCelebration', 'claimFriends'].includes(action) && !result.claimed_ids.length)
        || (action === 'claimShare' && !reply.activity.survey?.share_reward_claimed)
        || (action === 'settle' && toNum(reply.activity.survey?.personality_id) <= 0)
        || (action === 'saveAnswers' && (!reply.activity.survey || (params.clear
            ? Object.values(answersDto(reply.activity.survey.answers)).some(value => value > 0)
            : !Object.entries(input.answers).every(([key, value]) => answersDto(reply.activity.survey.answers)[key] === value))))) {
        fail('MUGE_RESULT_UNKNOWN', '操作状态未能确认，请刷新核对，勿重复提交');
    }
    const rewards = (result.awards || []).map(itemDto);
    try { return { activity: await getMugeActivity(phase), rewards }; }
    catch { return { activity: null, rewards, refreshRequired: true }; }
}

function operateMugeActivity(action: string, input: any = {}, phase: string = 'muge') {
    const pending = mutationTail.then(() => perform(action, input, phase));
    mutationTail = pending.catch(() => {});
    return pending;
}

module.exports = { getMugeActivity, operateMugeActivity };
