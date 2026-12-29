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
};

async function rpc(route: string, input: any = {}, writing = false): Promise<any> {
    const [service, method, reqType, resType] = ROUTES[route];
    if (!service) throw new Error(`未知餐厅接口: ${route}`);
    const req = types[`Rst${reqType}`];
    const res = types[`Rst${resType}`];
    if (!req || !res) throw new Error(`餐厅协议未加载: ${route}`);
    const body = req.encode(req.fromObject(input)).finish();
    const context = getAmbientSendContext();
    const reply = await network.sendMsgAsync(`gamepb.restaurantpb.${service}`, method, body, {
        beforeSend: () => context?.check(`gamepb.restaurantpb.${service}`, method) || null,
        onSent: () => { if (writing) context?.onSent(`gamepb.restaurantpb.${service}`, method); },
    });
    return res.decode(reply.body);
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
                try {
                    await runWithSendContext({ check: () => null, onSent: () => {} }, () => network.loginGameScene(previous));
                } catch (error: any) {
                    logWarn('餐厅', `恢复场景 ${previous} 失败：${error.message}`, { module: 'restaurant', event: 'restaurant_scene_restore' });
                    network.invalidateGameScene('餐厅操作结束后场景恢复未确认，需要重新登录');
                    if (result) Object.assign(result, { sceneRestored: false, refreshRequired: true, notice: '场景恢复未确认，账号需重新登录；请刷新核对操作结果' });
                }
            }
        }
    });
}

module.exports = { rpc, rpcActivity, inScene, isUnlocked };
