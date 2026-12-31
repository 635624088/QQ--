import type protobuf from 'protobufjs';
export {};

const network = require('../../utils/network');
const { types } = require('../../utils/proto');
const { runExclusiveAutomationTask } = require('../automation-lock');
const { getAmbientSendContext, runWithSendContext } = require('../ranch/context');
const { logWarn } = require('../../utils/utils');

// [service, method, request message, response message]
const ROUTES: Record<string, [string, string, string, string]> = {
    getRestaurant: ['RestaurantService', 'GetRestaurant', 'GetRestaurantRequest', 'GetRestaurantReply'],
    getRestaurantVisitorView: ['RestaurantService', 'GetRestaurantVisitorView', 'GetRestaurantVisitorViewRequest', 'GetRestaurantVisitorViewReply'],
    createRestaurant: ['RestaurantService', 'CreateRestaurant', 'CreateRestaurantRequest', 'CreateRestaurantReply'],
    renameRestaurant: ['RestaurantService', 'RenameRestaurant', 'RenameRestaurantRequest', 'RenameRestaurantReply'],
    setRestaurantCharacter: ['RestaurantService', 'SetRestaurantCharacter', 'SetRestaurantCharacterRequest', 'SetRestaurantCharacterReply'],
    getLayoutSet: ['RestaurantBuildService', 'GetLayoutSet', 'GetLayoutSetRequest', 'GetLayoutSetReply'],
    getLayout: ['RestaurantBuildService', 'GetLayout', 'GetLayoutRequest', 'GetLayoutReply'],
    buyLayout: ['RestaurantBuildService', 'BuyLayout', 'BuyLayoutRequest', 'BuyLayoutReply'],
    switchLayout: ['RestaurantBuildService', 'SwitchLayout', 'SwitchLayoutRequest', 'SwitchLayoutReply'],
    previewSaveLayout: ['RestaurantBuildService', 'PreviewSaveLayout', 'PreviewSaveLayoutRequest', 'PreviewSaveLayoutReply'],
    saveLayout: ['RestaurantBuildService', 'SaveLayout', 'SaveLayoutRequest', 'SaveLayoutReply'],
    renameLayout: ['RestaurantBuildService', 'RenameLayout', 'RenameLayoutRequest', 'RenameLayoutReply'],
    expandLayout: ['RestaurantBuildService', 'ExpandLayout', 'ExpandLayoutRequest', 'ExpandLayoutReply'],
    upgradeFurniture: ['RestaurantBuildService', 'UpgradeFurniture', 'UpgradeFurnitureRequest', 'UpgradeFurnitureReply'],
    getBuildInventory: ['RestaurantBuildService', 'GetBuildInventory', 'GetBuildInventoryRequest', 'GetBuildInventoryReply'],
    getFurnitureLimits: ['RestaurantBuildService', 'GetFurnitureLimits', 'GetFurnitureLimitsRequest', 'GetFurnitureLimitsReply'],
    getDecorLevelRewards: ['RestaurantBuildService', 'GetDecorLevelRewards', 'GetDecorLevelRewardsRequest', 'GetDecorLevelRewardsReply'],
    markBuildViewed: ['RestaurantBuildService', 'MarkBuildViewed', 'MarkBuildViewedRequest', 'MarkBuildViewedReply'],
    processOrders: ['RestaurantOrderService', 'ProcessOrders', 'ProcessOrdersRequest', 'ProcessOrdersReply'],
    getAllRecipeProgress: ['RestaurantRecipeService', 'GetAllRecipeProgress', 'GetAllRecipeProgressRequest', 'RecipeProgressOverview'],
    selectCuisine: ['RestaurantRecipeService', 'SelectCuisine', 'SelectCuisineRequest', 'SelectCuisineReply'],
    trialRecipe: ['RestaurantRecipeService', 'TrialRecipe', 'TrialRecipeRequest', 'TrialRecipeReply'],
    revealRecipe: ['RestaurantRecipeService', 'RevealRecipe', 'RevealRecipeRequest', 'RevealRecipeReply'],
    researchRecipe: ['RestaurantRecipeService', 'ResearchRecipe', 'ResearchRecipeRequest', 'ResearchRecipeReply'],
    speedUpRecipeResearch: ['RestaurantRecipeService', 'SpeedUpRecipeResearch', 'SpeedUpRecipeResearchRequest', 'SpeedUpRecipeResearchReply'],
    restockDish: ['RestaurantRecipeService', 'RestockDish', 'RestockDishRequest', 'RestockDishReply'],
    replaceDish: ['RestaurantRecipeService', 'ReplaceDish', 'ReplaceDishRequest', 'ReplaceDishReply'],
    recycleDish: ['RestaurantRecipeService', 'RecycleDish', 'RecycleDishRequest', 'RecycleDishReply'],
    markRecipeViewed: ['RestaurantRecipeService', 'MarkRecipeViewed', 'MarkRecipeViewedRequest', 'MarkRecipeViewedReply'],
    markResearchPopupViewed: ['RestaurantRecipeService', 'MarkResearchPopupViewed', 'MarkResearchPopupViewedRequest', 'MarkResearchPopupViewedReply'],
    markResearchableRedDot: ['RestaurantRecipeService', 'MarkResearchableRedDot', 'MarkResearchableRedDotRequest', 'MarkResearchableRedDotReply'],
    moochDish: ['RestaurantSocialService', 'MoochDish', 'MoochDishRequest', 'MoochDishReply'],
    cleanTrash: ['RestaurantSocialService', 'CleanTrash', 'CleanTrashRequest', 'CleanTrashReply'],
    cleanSocialItems: ['RestaurantSocialService', 'CleanSocialItems', 'CleanSocialItemsRequest', 'CleanSocialItemsReply'],
    trustCheckStart: ['RestaurantSocialService', 'TrustCheckStart', 'TrustCheckStartRequest', 'TrustCheckStartReply'],
    trustCheckDecide: ['RestaurantSocialService', 'TrustCheckDecide', 'TrustCheckDecideRequest', 'TrustCheckDecideReply'],
    trustCheckMarkViewed: ['RestaurantSocialService', 'TrustCheckMarkViewed', 'TrustCheckMarkViewedRequest', 'TrustCheckMarkViewedReply'],
    getEmployOverview: ['RestaurantStaffService', 'GetEmployOverview', 'GetEmployOverviewRequest', 'GetEmployOverviewResponse'],
    getStaffCandidates: ['RestaurantStaffService', 'GetStaffCandidates', 'GetStaffCandidatesRequest', 'GetStaffCandidatesResponse'],
    hireStaff: ['RestaurantStaffService', 'HireStaff', 'HireStaffRequest', 'HireStaffResponse'],
    changeStaffJob: ['RestaurantStaffService', 'ChangeStaffJob', 'ChangeStaffJobRequest', 'ChangeStaffJobResponse'],
    previewDismissStaff: ['RestaurantStaffService', 'PreviewDismissStaff', 'PreviewDismissStaffRequest', 'PreviewDismissStaffResponse'],
    dismissStaff: ['RestaurantStaffService', 'DismissStaff', 'DismissStaffRequest', 'DismissStaffResponse'],
    getEmploymentRecords: ['RestaurantStaffService', 'GetEmploymentRecords', 'GetEmploymentRecordsRequest', 'GetEmploymentRecordsResponse'],
    claimEmploymentReward: ['RestaurantStaffService', 'ClaimEmploymentReward', 'ClaimEmploymentRewardRequest', 'ClaimEmploymentRewardResponse'],
    previewResignEmployment: ['RestaurantStaffService', 'PreviewResignEmployment', 'PreviewResignEmploymentRequest', 'PreviewResignEmploymentResponse'],
    resignEmployment: ['RestaurantStaffService', 'ResignEmployment', 'ResignEmploymentRequest', 'ResignEmploymentResponse'],
    claimWage: ['RestaurantStaffService', 'ClaimWage', 'ClaimWageRequest', 'ClaimWageResponse'],
    getStudyCandidates: ['RestaurantStudyService', 'GetStudyCandidates', 'GetStudyCandidatesRequest', 'GetStudyCandidatesReply'],
    dispatchStudy: ['RestaurantStudyService', 'DispatchStudy', 'DispatchStudyRequest', 'DispatchStudyReply'],
    recallStudy: ['RestaurantStudyService', 'RecallStudy', 'RecallStudyRequest', 'RecallStudyReply'],
    payStudyTuition: ['RestaurantStudyService', 'PayStudyTuition', 'PayStudyTuitionRequest', 'PayStudyTuitionReply'],
    getStudyDispatches: ['RestaurantStudyService', 'GetStudyDispatches', 'GetStudyDispatchesRequest', 'GetStudyDispatchesReply'],
    getHostLearners: ['RestaurantStudyService', 'GetHostLearners', 'GetHostLearnersRequest', 'GetHostLearnersReply'],
    previewEvictLearner: ['RestaurantStudyService', 'PreviewEvictLearner', 'PreviewEvictLearnerRequest', 'PreviewEvictLearnerReply'],
    evictLearner: ['RestaurantStudyService', 'EvictLearner', 'EvictLearnerRequest', 'EvictLearnerReply'],
    exposeLearner: ['RestaurantStudyService', 'ExposeLearner', 'ExposeLearnerRequest', 'ExposeLearnerReply'],
    enterFriend: ['visitpb.VisitService', 'EnterScene', 'EnterSceneRequest', 'EnterSceneReply'],
    leaveFriend: ['visitpb.VisitService', 'LeaveScene', 'LeaveSceneRequest', 'LeaveSceneReply'],
    bag: ['itempb.ItemService', 'GetBag', 'GetBagRequest', 'GetBagReply'],
};

async function rpc(route: string, input: any = {}, writing = false): Promise<any> {
    const entry = ROUTES[route];
    if (!entry) throw new Error(`未知餐厅接口: ${route}`);
    const [service, method, reqType, resType] = entry;
    const req = types[`Rst${reqType}`];
    const res = types[`Rst${resType}`];
    if (!req || !res) throw new Error(`餐厅协议未加载: ${route}`);
    const body = req.encode(req.fromObject(input)).finish();
    const context = getAmbientSendContext();
    const fullService = service.includes('.') ? `gamepb.${service}` : `gamepb.restaurantpb.${service}`;
    const reply = await network.sendMsgAsync(fullService, method, body, {
        beforeSend: () => context?.check(fullService, method) || null,
        onSent: () => { if (writing) context?.onSent(fullService, method); },
    });
    return res.decode(reply.body);
}

/**
 * 进入好友的餐厅场景执行一段逻辑，完成后自动离开。
 * 偷师等操作必须先处于对方餐厅场景内，否则服务端会拒绝（1054114）。
 */
async function withFriendRestaurant<T>(hostGid: number, hostType: number, fn: () => Promise<T>): Promise<T> {
    if (!hostGid || hostGid <= 0) return fn();
    const enterInput: Record<string, number> = { host_gid: hostGid, global_scene_id: 3, reason: 2 };
    const leaveInput: Record<string, number> = { host_gid: hostGid, global_scene_id: 3 };
    if (hostType > 0) {
        enterInput.host_type = hostType;
        leaveInput.host_type = hostType;
    }
    await rpc('enterFriend', enterInput, true);
    try {
        return await fn();
    } finally {
        try {
            await rpc('leaveFriend', leaveInput, true);
        } catch {
            // 离开好友餐厅失败不覆盖已完成的主操作结果
        }
    }
}

async function rpcActivity(method: 'List' | 'Operate', reqType: string, resType: string, input: any = {}): Promise<any> {
    const req = types[reqType];
    const res = types[resType];
    if (!req || !res) throw new Error(`活动协议未加载: ${reqType}`);
    const body = req.encode(req.fromObject(input)).finish();
    const reply = await network.sendMsgAsync('gamepb.activitypb.ActivityService', method, body);
    return res.decode(reply.body);
}

function isUnlocked(): boolean {
    return network.getUserState().unlockedSceneIds.includes(3);
}

function inScene(run: (sceneRestaurant: any) => Promise<any>): Promise<any> {
    // priority: true 让前台餐厅读取/操作优先于后台排队任务；若已在后台自动化锁内调用则按重入直接执行。
    return runExclusiveAutomationTask('restaurant.scene', async () => {
        if (!isUnlocked()) throw Object.assign(new Error('餐厅尚未解锁'), { code: 'RESTAURANT_LOCKED' });
        const previous = network.getUserState().globalSceneId;
        const socket = network.getWs();
        let result: any;
        try {
            const scene = previous === 3 ? null : await network.loginGameScene(3);
            const data = scene?.restaurant_scene_ext_data ? types.RestaurantSceneExtData.decode(scene.restaurant_scene_ext_data) : null;
            result = await run(data?.restaurant || null);
            return result;
        } finally {
            if (previous !== 3 && network.getWs() === socket) {
                let restored = false;
                let lastError: any;
                for (let attempt = 0; attempt < 2 && !restored && network.getWs() === socket; attempt++) {
                    try {
                        await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                        restored = true;
                    } catch (retryError: any) {
                        lastError = retryError;
                    }
                }
                if (!restored) {
                    logWarn('餐厅', `恢复场景 ${previous} 失败：${lastError?.message || '未知错误'}`, { module: 'restaurant', event: 'restaurant_scene_restore' });
                    network.invalidateGameScene('餐厅操作结束后场景恢复未确认，需要重新登录');
                    if (result) Object.assign(result, { sceneRestored: false, refreshRequired: true, notice: '场景恢复未确认，账号需重新登录；请刷新核对操作结果' });
                }
            }
        }
    }, { priority: true });
}

module.exports = { rpc, rpcActivity, inScene, isUnlocked, withFriendRestaurant };
