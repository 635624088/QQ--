export {};

const { rpc, rpcActivity, inScene } = require('./transport');
const { types } = require('../../utils/proto');
const { getServerTimeSec, toNum } = require('../../utils/utils');
const { getUserState, sendMsgAsync } = require('../../utils/network');
const { getItemById, getItemImageById } = require('../../config/gameConfig');

function toPlainMessage(message: any): any {
    if (!message) return null;
    if (typeof message.$type?.toObject === 'function') {
        return message.$type.toObject(message, { longs: Number, enums: Number, defaults: true, arrays: true, objects: true });
    }
    return message;
}

async function execute(action: string, input: any = {}): Promise<any> {
    const data = input || {};
    switch (action) {
        case 'getRestaurant': return rpc('getRestaurant');
        case 'createRestaurant': return rpc('createRestaurant', { name: String(data.name || ''), cuisine_id: toNum(data.cuisineId), character_id: toNum(data.characterId) }, true);
        case 'renameRestaurant': return rpc('renameRestaurant', { name: String(data.name || '') }, true);
        case 'setCharacter': return rpc('setRestaurantCharacter', { character_id: toNum(data.characterId) }, true);
        case 'processOrders': {
            const orders = Array.isArray(data.orders) ? data.orders.map((row: any) => ({ place_id: toNum(row.place_id ?? row.placeId), client_order_id: toNum(row.client_order_id ?? row.clientOrderId) })) : [];
            const checkout_order_ids = Array.isArray(data.checkoutOrderIds) ? data.checkoutOrderIds.map(toNum)
                : Array.isArray(data.checkout_order_ids) ? data.checkout_order_ids.map(toNum) : [];
            return rpc('processOrders', { orders, checkout_order_ids, timestamp: toNum(data.timestamp) || getServerTimeSec() * 1000 }, true);
        }
        case 'restockDish': {
            if (data.all) return rpc('restockDish', { all: {} }, true);
            return rpc('restockDish', { slot: { slot_id: toNum(data.slotId ?? data.slot_id), dish_id: toNum(data.dishId ?? data.dish_id), count: toNum(data.count) } }, true);
        }
        case 'restockAll': return rpc('restockDish', { all: {} }, true);
        case 'researchRecipe': return rpc('researchRecipe', { dish_id: toNum(data.dishId ?? data.dish_id) }, true);
        case 'speedUpResearch': return rpc('speedUpRecipeResearch', { dish_id: toNum(data.dishId ?? data.dish_id), count: toNum(data.count) || 1 }, true);
        case 'selectCuisine': return rpc('selectCuisine', { cuisine_id: toNum(data.cuisineId ?? data.cuisine_id) }, true);
        case 'trialRecipe': return rpc('trialRecipe', { dish_id: toNum(data.dishId ?? data.dish_id), ingredient_ids: (data.ingredientIds || data.ingredient_ids || []).map(toNum) }, true);
        case 'revealRecipe': return rpc('revealRecipe', { dish_id: toNum(data.dishId ?? data.dish_id) }, true);
        case 'replaceDish': return rpc('replaceDish', { slot_id: toNum(data.slotId ?? data.slot_id), dish_id: toNum(data.dishId ?? data.dish_id) }, true);
        case 'recycleDish': return rpc('recycleDish', { slot_id: toNum(data.slotId ?? data.slot_id), dish_id: toNum(data.dishId ?? data.dish_id), count: toNum(data.count) }, true);
        case 'expandLayout': return rpc('expandLayout', { x_cells: toNum(data.xCells ?? data.x_cells), y_cells: toNum(data.yCells ?? data.y_cells) }, true);
        case 'upgradeFurniture': return rpc('upgradeFurniture', { instance_id: toNum(data.instanceId ?? data.instance_id) }, true);
        case 'switchLayout': return rpc('switchLayout', { layout_id: toNum(data.layoutId ?? data.layout_id) }, true);
        case 'buyLayout': return rpc('buyLayout', { layout_id: toNum(data.layoutId ?? data.layout_id), expected_costs: Array.isArray(data.expectedCosts) ? data.expectedCosts.map((row: any) => ({ id: toNum(row.id), count: toNum(row.count) })) : [] }, true);
        case 'renameLayout': return rpc('renameLayout', { layout_id: toNum(data.layoutId ?? data.layout_id), name: String(data.name || '') }, true);
        case 'saveLayout': return rpc('saveLayout', { layout_id: toNum(data.layoutId ?? data.layout_id), change: data.change || {}, name: String(data.name || '') }, true);
        case 'previewSaveLayout': return rpc('previewSaveLayout', { layout_id: toNum(data.layoutId ?? data.layout_id), change: data.change || {} }, true);
        case 'getLayoutSet': return rpc('getLayoutSet');
        case 'getLayout': return rpc('getLayout', { layout_id: toNum(data.layoutId ?? data.layout_id) });
        case 'getBuildInventory': return rpc('getBuildInventory');
        case 'getDecorLevelRewards': return rpc('getDecorLevelRewards');
        case 'getFurnitureLimits': return rpc('getFurnitureLimits', { type: toNum(data.type), start_level: toNum(data.startLevel), end_level: toNum(data.endLevel) });
        case 'hireStaff': {
            const targets = Array.isArray(data.targets) ? data.targets
                : [{ source: toNum(data.source), target_id: toNum(data.targetId ?? data.target_id), tier_id: toNum(data.tierId ?? data.tier_id), job: toNum(data.job), ark_token: String(data.arkToken || ''), cfg_id: toNum(data.cfgId ?? data.cfg_id) }];
            return rpc('hireStaff', { targets }, true);
        }
        case 'changeStaffJob': return rpc('changeStaffJob', { employment_id: toNum(data.employmentId ?? data.employment_id), job: toNum(data.job) }, true);
        case 'previewDismissStaff': return rpc('previewDismissStaff', { employment_id: toNum(data.employmentId ?? data.employment_id) });
        case 'dismissStaff': return rpc('dismissStaff', { employment_id: toNum(data.employmentId ?? data.employment_id) }, true);
        case 'claimWage': return rpc('claimWage', { employment_ids: (data.employmentIds || data.employment_ids || [toNum(data.employmentId ?? data.employment_id)]).map(toNum).filter(Boolean) }, true);
        case 'claimEmploymentReward': return rpc('claimEmploymentReward', { employment_ids: (data.employmentIds || data.employment_ids || [toNum(data.employmentId ?? data.employment_id)]).map(toNum).filter(Boolean) }, true);
        case 'resignEmployment': return rpc('resignEmployment', { employment_id: toNum(data.employmentId ?? data.employment_id) }, true);
        case 'previewResignEmployment': return rpc('previewResignEmployment', { employment_id: toNum(data.employmentId ?? data.employment_id) });
        case 'getEmploymentRecords': return rpc('getEmploymentRecords');
        case 'getStaffCandidates': return rpc('getStaffCandidates', { ark_sharer_gid: toNum(data.arkSharerGid ?? data.ark_sharer_gid), ark_token: String(data.arkToken || data.ark_token || '') });
        case 'getEmployOverview': return rpc('getEmployOverview');
        case 'getVisitorView': return rpc('getRestaurantVisitorView', { host_gid: toNum(data.hostGid ?? data.host_gid), host_type: toNum(data.hostType ?? data.host_type) });
        case 'claimTasks': return require('./tasks').claimAll();
        case 'claimTask': return require('./tasks').claimOne(toNum(data.taskId ?? data.task_id), !!data.doShared);
        case 'claimDailyGift': return require('./mall').claimDailyGift();
        case 'claimShareGift': return require('./mall').claimRestaurantShareGift(!!data.force);
        case 'getStudyCandidates': return rpc('getStudyCandidates', { host_gid: toNum(data.hostGid ?? data.host_gid), host_type: toNum(data.hostType ?? data.host_type) });
        case 'dispatchStudy': return rpc('dispatchStudy', { host_gid: toNum(data.hostGid ?? data.host_gid), dish_id: toNum(data.dishId ?? data.dish_id), host_type: toNum(data.hostType ?? data.host_type) }, true);
        case 'recallStudy': return rpc('recallStudy', { dispatch_id: toNum(data.dispatchId ?? data.dispatch_id) }, true);
        case 'payStudyTuition': return rpc('payStudyTuition', { dispatch_id: toNum(data.dispatchId ?? data.dispatch_id) }, true);
        case 'getStudyDispatches': return rpc('getStudyDispatches');
        case 'getHostLearners': return rpc('getHostLearners');
        case 'previewEvictLearner': return rpc('previewEvictLearner', { learner_gid: toNum(data.learnerGid ?? data.learner_gid), dispatch_id: toNum(data.dispatchId ?? data.dispatch_id) });
        case 'evictLearner': return rpc('evictLearner', { learner_gid: toNum(data.learnerGid ?? data.learner_gid), dispatch_id: toNum(data.dispatchId ?? data.dispatch_id), preview_token: String(data.previewToken || data.preview_token || '') }, true);
        case 'exposeLearner': return rpc('exposeLearner', { host_gid: toNum(data.hostGid ?? data.host_gid), learner_gid: toNum(data.learnerGid ?? data.learner_gid), dispatch_id: toNum(data.dispatchId ?? data.dispatch_id) }, true);
        case 'cleanTrash': return rpc('cleanTrash', { host_gid: toNum(data.hostGid ?? data.host_gid), trash_ids: (data.trashIds || data.trash_ids || []).map(toNum) }, true);
        case 'cleanSocialItems': return rpc('cleanSocialItems', { instance_ids: (data.instanceIds || data.instance_ids || []).map(toNum) }, true);
        case 'moochDish': return rpc('moochDish', { host_gid: toNum(data.hostGid ?? data.host_gid) }, true);
        case 'trustCheckStart': return rpc('trustCheckStart', { employment_id: toNum(data.employmentId ?? data.employment_id), option: toNum(data.option) }, true);
        case 'trustCheckDecide': return rpc('trustCheckDecide', { employment_id: toNum(data.employmentId ?? data.employment_id), check_id: toNum(data.checkId ?? data.check_id), option: toNum(data.option) }, true);
        case 'trustCheckMarkViewed': return rpc('trustCheckMarkViewed', { employment_id: toNum(data.employmentId ?? data.employment_id), check_id: toNum(data.checkId ?? data.check_id) }, true);
        case 'useItem': {
            const itemId = toNum(data.itemId ?? data.item_id);
            const count = Math.max(1, toNum(data.count) || 1);
            const metadata = getItemById(itemId);
            let uid = toNum(data.uid ?? data.itemUid);
            if (!uid && itemId > 0) {
                // 官方 ItemService.Use 对餐厅外卖与放置类道具要求携带背包条目 uid，未传时会报 1000020。
                const bagReply = await rpc('bag', { global_scene_id: 3 }).catch(() => null);
                const pool = [
                    ...(Array.isArray(bagReply?.physical_items) ? bagReply.physical_items : []),
                    ...(Array.isArray(bagReply?.virtual_items) ? bagReply.virtual_items : []),
                ];
                const matched = pool.find((entry: any) => toNum(entry?.id ?? entry?.item_id) === itemId && toNum(entry?.uid) > 0);
                if (matched) uid = toNum(matched.uid);
            }
            const hostGid = toNum(data.hostGid ?? data.host_gid);
            const useConfigId = toNum(data.useConfigId ?? data.use_config_id);
            const hasTarget = !!(hostGid || useConfigId || data.useConfigId !== undefined || data.use_config_id !== undefined);
            const effectiveHostGid = hostGid || toNum(getUserState().gid);
            const itemPayload: Record<string, any> = uid > 0 ? { id: itemId, count, uid } : { id: itemId, count };
            const targetCandidates: Array<Record<string, any> | undefined> = [];
            if (hasTarget) {
                targetCandidates.push({ host_gid: effectiveHostGid, use_config_id: useConfigId });
                if (useConfigId === 0) {
                    targetCandidates.push({ host_gid: effectiveHostGid });
                } else if (hostGid > 0) {
                    targetCandidates.push({ host_gid: effectiveHostGid, use_config_id: 0 });
                    targetCandidates.push({ host_gid: effectiveHostGid });
                }
            } else {
                targetCandidates.push(undefined);
                if (effectiveHostGid > 0) {
                    targetCandidates.push({ host_gid: effectiveHostGid, use_config_id: 0 });
                }
            }
            let reply: any = null;
            let lastError: any = null;
            for (const target of targetCandidates) {
                try {
                    const request = types.UseRequest.create({ item: itemPayload, target });
                    const body = types.UseRequest.encode(request).finish();
                    const { body: replyBody } = await sendMsgAsync('gamepb.itempb.ItemService', 'Use', body);
                    reply = types.UseReply.decode(replyBody);
                    break;
                } catch (cause: any) {
                    lastError = cause;
                    const text = `${cause?.code ?? ''} ${cause?.message || cause || ''}`;
                    // 只有 1000020（参数组合不对）才换候选重试，其他错误直接抛出。
                    if (!text.includes('1000020')) throw cause;
                }
            }
            if (!reply) throw lastError;
            return { reply, metadata };
        }
        default: throw Object.assign(new Error(`未知餐厅操作: ${action}`), { code: 'INVALID_ACTION' });
    }
}

async function executeActivity(method: 'List' | 'Operate', input: any = {}): Promise<any> {
    if (method === 'List') return rpcActivity('List', 'ActivityListRequest', 'ActivityListReply', { game_scene_id: 3 });
    return rpcActivity('Operate', 'OperateRequest', 'OperateReply', input);
}

async function manual(action: string, input: any = {}): Promise<any> {
    const result = await inScene(async () => execute(action, input));
    return result?.reply ? { ...toPlainMessage(result.reply), metadata: result.metadata || null } : toPlainMessage(result);
}

module.exports = { execute, executeActivity, manual, toPlainMessage };
