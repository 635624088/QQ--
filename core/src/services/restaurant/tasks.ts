export {};

const { sendMsgAsync } = require('../../utils/network');
const { types } = require('../../utils/proto');
const { toLong, toNum, log, sleep } = require('../../utils/utils');
const { getItemById } = require('../../config/gameConfig');

async function getTaskInfoRaw(): Promise<any> {
    const body = types.TaskInfoRequest.encode(types.TaskInfoRequest.create({ global_scene_id: 3 })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.taskpb.TaskService', 'TaskInfo', body);
    return types.TaskInfoReply.decode(replyBody);
}

async function getTasksData(): Promise<any> {
    const reply = await getTaskInfoRaw();
    const plain = types.TaskInfoReply.toObject(reply, { longs: Number, enums: Number, defaults: true, arrays: true, objects: true });
    const enrich = (list: any[]) => (Array.isArray(list) ? list : []).map((task: any) => ({
        ...task,
        rewards: (Array.isArray(task.rewards) ? task.rewards : []).map((reward: any) => ({
            ...reward, name: getItemById(toNum(reward.id))?.name || `物品 #${toNum(reward.id)}`,
        })).concat((Array.isArray(task.extra_rewards) ? task.extra_rewards : []).map((reward: any) => ({
            ...reward, name: getItemById(toNum(reward.id))?.name || `物品 #${toNum(reward.id)}`,
        }))),
    }));
    return plain.task_info ? {
        growthTasks: enrich(plain.task_info.growth_tasks),
        dailyTasks: enrich(plain.task_info.daily_tasks),
        otherTasks: enrich(plain.task_info.tasks),
        actives: plain.task_info.actives || [],
    } : { growthTasks: [], dailyTasks: [], otherTasks: [], actives: [] };
}

async function claimOne(taskId: number, doShared: boolean = false): Promise<any> {
    const body = types.ClaimTaskRewardRequest.encode(types.ClaimTaskRewardRequest.create({
        id: toLong(taskId), do_shared: doShared,
    })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.taskpb.TaskService', 'ClaimTaskReward', body);
    return types.ClaimTaskRewardReply.decode(replyBody);
}

function taskList(info: any): any[] {
    return [
        ...(Array.isArray(info?.growth_tasks) ? info.growth_tasks : []),
        ...(Array.isArray(info?.daily_tasks) ? info.daily_tasks : []),
        ...(Array.isArray(info?.tasks) ? info.tasks : []),
    ];
}

async function claimAll(): Promise<number> {
    let total = 0;
    const attempted = new Set<number>();
    for (let pass = 0; pass < 5; pass++) {
        const reply = await getTaskInfoRaw();
        const info = reply?.task_info;
        if (!info) break;
        const claimable = taskList(info).filter((task: any) => {
            const id = toNum(task?.id);
            if (id <= 0 || attempted.has(id)) return false;
            if ([4, 5].includes(toNum(task?.task_type))) return false;
            if (!task?.is_unlocked || task?.is_claimed) return false;
            const progress = toNum(task?.progress);
            const target = toNum(task?.total_progress);
            return target > 0 && progress >= target;
        });
        if (!claimable.length) break;
        let claimedThisPass = 0;
        for (const task of claimable) {
            const id = toNum(task.id);
            attempted.add(id);
            try {
                const useShare = toNum(task.share_multiple) > 1;
                const result = await claimOne(id, useShare);
                const rewardNames = (result?.items || []).map((item: any) => `${toNum(item.id)}×${toNum(item.count)}`).join('、');
                log('餐厅', `领取任务奖励：${task.desc || id}${useShare ? `（分享 ${task.share_multiple} 倍）` : ''}${rewardNames ? ` → ${rewardNames}` : ''}`, {
                    module: 'restaurant', event: 'restaurant_task_claim', result: 'ok', taskId: id,
                });
                total++;
                claimedThisPass++;
                await sleep(250);
            } catch (error: any) {
                log('餐厅', `领取任务奖励失败：${task.desc || id} ${error?.message || error}`, {
                    module: 'restaurant', event: 'restaurant_task_claim', result: 'error', taskId: id,
                });
            }
        }
        if (!claimedThisPass) break;
    }
    return total;
}

module.exports = { getTaskInfoRaw, getTasksData, claimOne, claimAll, taskList };
