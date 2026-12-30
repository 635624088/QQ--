export {};

const { types } = require('../../utils/proto');
const { rpc, rpcActivity, inScene, isUnlocked } = require('./transport');
const { getServerTimeSec, toNum, log } = require('../../utils/utils');
const { sendMsgAsync, getUserState } = require('../../utils/network');
const warehouse = require('../warehouse');
const cfg = require('../../config/restaurantConfig');
const { getItemById, getItemImageById } = require('../../config/gameConfig');
const tasksService = require('./tasks');

const R = (name: string) => types[`Rst${name}`];
const plain = (name: string, value: any) => {
    const type = R(name);
    if (!type || value == null) return value ?? null;
    return type.toObject(value, { longs: Number, enums: Number, defaults: true, arrays: true, objects: true });
};
const list = (value: any) => Array.isArray(value) ? value : [];
const ms = (value: any) => {
    const n = toNum(value);
    return n > 0 && n < 100_000_000_000 ? n * 1000 : n;
};

function errText(error: any): string {
    return String(error?.message || error || '操作失败');
}

async function safe<T>(work: () => Promise<T>, fallback: T): Promise<T> {
    try { return await work(); } catch { return fallback; }
}

async function getRestaurantRaw(): Promise<any> {
    const reply = await rpc('getRestaurant');
    return reply?.restaurant || null;
}

async function getRecipeRaw(): Promise<any> {
    return rpc('getAllRecipeProgress');
}

async function getEmployRaw(): Promise<any> {
    return rpc('getEmployOverview');
}

async function getStudyRaw(): Promise<any> {
    return rpc('getStudyDispatches');
}

async function getStaffCandidatesRaw(): Promise<any> {
    return rpc('getStaffCandidates', {});
}

async function getBuilderRaw(): Promise<any> {
    const restaurant = await getRestaurantRaw();
    const set = await safe(() => rpc('getLayoutSet'), { layout_set: { active_layout_id: 0, briefs: [] }, products: [], expansion: null });
    const active = set?.layout_set?.active_layout_id || restaurant?.layout?.layout_id || 0;
    const layout = active > 0 ? await safe(() => rpc('getLayout', { layout_id: active }), null) : null;
    const inventory = await safe(() => rpc('getBuildInventory'), null);
    const limits = await safe(() => rpc('getFurnitureLimits', {}), null);
    return { restaurant, layoutSet: set, layout, inventory, limits };
}

function flattenActivityGroups(items: any[]): any[] {
    const out: any[] = [];
    for (const item of list(items)) {
        out.push(item);
        if (Array.isArray(item?.children)) out.push(...flattenActivityGroups(item.children));
    }
    return out;
}

function taskEventsFromReply(reply: any): any[] {
    return flattenActivityGroups(reply?.activities || []).map((group: any) => {
        const content = group?.activity || {};
        const task = group?.task;
        if (!task) return null;
        return {
            id: toNum(content.activity_id),
            name: String(content.name || ''),
            type: toNum(content.type),
            beginTime: toNum(content.begin_time),
            endTime: toNum(content.end_time),
            sortOrder: toNum(content.sort_order),
            tierPoints: toNum(task.tier_points),
            tasks: list(task.tasks).map((row: any) => ({
                taskId: toNum(row.task_id), progress: toNum(row.progress), target: toNum(row.target),
                status: toNum(row.status), desc: String(row.desc || ''), unlockDay: toNum(row.unlock_day),
                rewards: list(row.reward).map((x: any) => ({ id: toNum(x.id), count: toNum(x.count) })),
            })),
            tiers: list(task.tiers).map((row: any) => ({
                tierId: toNum(row.tier_id), threshold: toNum(row.threshold), status: toNum(row.status),
                rewards: list(row.reward).map((x: any) => ({ id: toNum(x.id), count: toNum(x.count) })),
            })),
        };
    }).filter(Boolean);
}

async function getActivityTaskEvents(): Promise<any[]> {
    const reply = await rpcActivity('List', 'ActivityListRequest', 'ActivityListReply', { game_scene_id: 3 });
    return taskEventsFromReply(reply);
}

function filterValidFriends(reply: any): any[] {
    const blocked = new Set<number>();
    for (const row of [...(reply?.blocked_players || []), ...(reply?.blocked_by_players || [])]) {
        const gid = toNum(row?.gid);
        if (gid > 0) blocked.add(gid);
    }
    return (reply?.game_friends || []).filter((friend: any) => {
        const gid = toNum(friend?.gid);
        return gid > 0 && !!friend?.open_id && !blocked.has(gid);
    });
}

async function getFriendsRaw(): Promise<any[]> {
    const body = types.GetAllFriendsRequest.encode(types.GetAllFriendsRequest.create({ global_scene_id: 3 })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.friendpb.FriendService', 'GetAll', body);
    const reply = types.GetAllFriendsReply.decode(replyBody);
    return filterValidFriends(reply);
}

async function getFriendsPlain(): Promise<any[]> {
    const body = types.GetAllFriendsRequest.encode(types.GetAllFriendsRequest.create({ global_scene_id: 3 })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.friendpb.FriendService', 'GetAll', body);
    const reply = types.GetAllFriendsReply.decode(replyBody);
    const valid = new Set(filterValidFriends(reply).map((friend: any) => toNum(friend.gid)));
    const plain = types.GetAllFriendsReply.toObject(reply, { longs: Number, enums: Number, defaults: true, arrays: true, objects: true });
    return (plain.game_friends || []).filter((friend: any) => valid.has(toNum(friend.gid)));
}

function levelInfo(level: number) {
    return cfg.getRestaurantLevelInfo(level) || {};
}

function recipeList(overview: any): any[] {
    const recipes = overview?.recipes || {};
    const entries = Array.isArray(recipes) ? recipes : Object.values(recipes);
    return entries.map((row: any) => row).filter(Boolean);
}

function decorateDish(row: any, progress?: any) {
    const idle = cfg.getRestaurantDish(toNum(row?.dish_id));
    const state = progress ? toNum(progress.recipe_state) : 0;
    return {
        dishId: toNum(row?.dish_id), name: idle?.name || `菜品 #${toNum(row?.dish_id)}`, type: idle?.dish_type || '',
        cuisineId: toNum(idle?.cuisine_id), description: idle?.description || '', exp: toNum(idle?.exp),
        diningTime: toNum(idle?.dining_time), cookTime: toNum(idle?.cook_time), cond: idle?.cond || '',
        buyPrice: idle?.buy_price || '', sellPrice: idle?.sell_price || '', researchCost: idle?.research_cost || '',
        proficiencyCap: toNum(idle?.proficiency_cap), recipeState: state, proficiency: toNum(progress?.proficiency),
        hasRedDot: !!progress?.has_red_dot, learnSource: toNum(progress?.learn_source),
        researchProgress: progress?.research_progress ? {
            startAtMs: toNum(progress.research_progress.start_at_ms), durationMs: toNum(progress.research_progress.duration_ms),
            endAtMs: toNum(progress.research_progress.end_at_ms), popupUnshown: !!progress.research_progress.popup_unshown,
        } : null,
        trialProgress: progress?.trial_progress ? {
            failCount: toNum(progress.trial_progress.fail_count),
            canReveal: !!progress.trial_progress.can_reveal,
            ingredientIds: (progress.trial_progress.ingredient_ids || []).map(toNum),
        } : null,
        ingredientCount: toNum(idle?.ingredient_count),
        candidateIngredients: String(idle?.candidate_ingredients || '').split(';').map((x: string) => toNum(x)).filter(Boolean),
        hintCost: idle?.hint_cost || '',
    };
}

function dishCatalog(overview: any) {
    const progressMap = new Map<number, any>();
    for (const p of recipeList(overview)) progressMap.set(toNum(p.dish_id), p);
    return cfg.dishes.map((row: any) => decorateDish(row, progressMap.get(toNum(row.dish_id))));
}

async function getRecipesData(): Promise<any> {
    const [overview, restaurant] = await Promise.all([getRecipeRaw(), safe(getRestaurantRaw, null)]);
    return {
        overview: plain('RecipeProgressOverview', overview),
        slots: restaurant?.dish_slots ? plain('DishSlots', restaurant.dish_slots) : { main_slot: [], side_slot: [] },
        cuisineId: toNum(overview?.cuisine_id),
        cuisine: cfg.getRestaurantCuisine(toNum(overview?.cuisine_id)) || null,
        cuisineChangesUsed: toNum(overview?.cuisine_changes_used),
        settings: overview?.settings || null,
        dishes: dishCatalog(overview),
        cuisines: cfg.cuisines,
        ingredients: (cfg.ingredients || []).map((row: any) => ({
            ...row,
            image: getItemImageById(toNum(row.ingredient_id)),
        })),
    };
}

async function getStaffData(): Promise<any> {
    const [overview, candidates] = await Promise.all([
        safe(getEmployRaw, null),
        safe(getStaffCandidatesRaw, null),
    ]);
    return {
        overview: plain('GetEmployOverviewResponse', overview),
        candidates: plain('GetStaffCandidatesResponse', candidates)?.candidates || [],
        tiers: cfg.staffTiers,
        roles: cfg.roles,
        buffs: cfg.buffs,
    };
}

async function getBuildData(): Promise<any> {
    const raw = await getBuilderRaw();
    const inventory = raw.inventory ? plain('GetBuildInventoryReply', raw.inventory) : null;
    return {
        layoutSet: raw.layoutSet ? plain('GetLayoutSetReply', raw.layoutSet) : null,
        layout: raw.layout ? plain('GetLayoutReply', raw.layout) : null,
        inventory,
        limits: raw.limits ? plain('GetFurnitureLimitsReply', raw.limits) : null,
        expansion: raw.restaurant?.expansion ? plain('Expansion', raw.restaurant.expansion) : null,
        furniture: cfg.furniture,
        furnitureLevels: cfg.furnitureLevels,
        furnitureLevelNeeds: cfg.furnitureLevelNeeds,
        expansions: cfg.expansions,
        schemes: cfg.layoutSchemes,
        slots: cfg.layoutSchemes.map(row => row.slot),
    };
}

async function getStudyData(): Promise<any> {
    const [dispatches, friends, overview, hostLearners] = await Promise.all([
        safe(getStudyRaw, null),
        safe(getFriendsPlain, []),
        safe(getRecipeRaw, null),
        safe(() => rpc('getHostLearners'), null),
    ]);
    const records = plain('GetStudyDispatchesReply', dispatches)?.records || [];
    return {
        records,
        hostLearners: hostLearners ? plain('GetHostLearnersReply', hostLearners) : null,
        friends: friends.map((friend: any) => ({
            gid: toNum(friend.gid), name: String(friend.name || ''), remark: String(friend.remark || ''),
            avatarUrl: String(friend.avatar_url || ''),
            restaurant: friend.restaurant ? {
                name: friend.restaurant.restaurant?.name || '', level: toNum(friend.restaurant.restaurant?.level),
                exp: toNum(friend.restaurant.restaurant?.exp), coin: toNum(friend.restaurant.restaurant?.coin),
                canStudy: !!friend.restaurant.study?.can_study,
                receptionFree: toNum(friend.restaurant.study?.reception_free),
                canSocial: !!friend.restaurant.social?.can_social,
                canMooch: !!friend.restaurant.social?.can_mooch,
                canCleanTrash: !!friend.restaurant.social?.can_clean_trash,
            } : null,
        })).filter((friend: any) => friend.restaurant),
        dishes: dishCatalog(overview),
    };
}


async function getGrowthFundEvents(): Promise<any[]> {
    const reply = await rpcActivity('List', 'ActivityListRequest', 'ActivityListReply', { game_scene_id: 3 });
    return flattenActivityGroups(reply?.activities || []).map((group: any) => {
        const fund = group?.growth_fund;
        if (!fund) return null;
        const content = group.activity || {};
        return {
            id: toNum(content.activity_id), name: String(content.name || ''), beginTime: toNum(content.begin_time), endTime: toNum(content.end_time),
            unlocked: !!fund.unlocked,
            tiers: list(fund.tiers).map((tier: any) => ({
                tierId: toNum(tier.tier_id), groupId: toNum(tier.group_id), state: toNum(tier.state),
                claimable: tier.claimable === true || toNum(tier.state) === 2, reached: !!tier.reached,
                freeRewards: list(tier.free_reward).map((x: any) => ({ id: toNum(x.id), count: toNum(x.count), name: getItemById(toNum(x.id))?.name || `物品 #${toNum(x.id)}` })),
                rewards: list(tier.reward).map((x: any) => ({ id: toNum(x.id), count: toNum(x.count), name: getItemById(toNum(x.id))?.name || `物品 #${toNum(x.id)}` })),
            })),
        };
    }).filter(Boolean);
}


async function getInviteGiftEvents(): Promise<any[]> {
    const reply = await rpcActivity('List', 'ActivityListRequest', 'ActivityListReply', { game_scene_id: 3 });
    return flattenActivityGroups(reply?.activities || []).map((group: any) => {
        const gift = group?.invite_gift;
        if (!gift) return null;
        const content = group.activity || {};
        return {
            id: toNum(content.activity_id), name: String(content.name || ''), beginTime: toNum(content.begin_time), endTime: toNum(content.end_time),
            validInvites: toNum(gift.valid_invites),
            tiers: list(gift.tiers).map((tier: any) => ({
                tierId: toNum(tier.tier_id), requiredInvites: toNum(tier.required_invites), status: toNum(tier.status),
                progress: toNum(tier.progress), claimable: toNum(tier.status) === 1,
                rewards: list(tier.reward).map((x: any) => ({ id: toNum(x.id), count: toNum(x.count), name: getItemById(toNum(x.id))?.name || `物品 #${toNum(x.id)}` })),
            })),
        };
    }).filter(Boolean);
}

async function getEventsData(): Promise<any> {
    const events = await safe(getActivityTaskEvents, []);
    const growthFunds = await safe(getGrowthFundEvents, []);
    const inviteEvents = await safe(getInviteGiftEvents, []);
    const rewardsMeta = new Map<number, any>();
    for (const event of events) for (const row of [...(event.tasks || []), ...(event.tiers || [])]) for (const reward of row.rewards || []) {
        if (!rewardsMeta.has(reward.id)) rewardsMeta.set(reward.id, { id: reward.id, name: getItemById(reward.id)?.name || ('物品 #' + reward.id), image: getItemImageById(reward.id) || '' });
    }
    const decorated = events.map((event: any) => ({
        ...event,
        tasks: event.tasks.map((row: any) => ({ ...row, rewards: row.rewards.map((x: any) => ({ ...x, ...rewardsMeta.get(x.id) })) })),
        tiers: event.tiers.map((row: any) => ({ ...row, rewards: row.rewards.map((x: any) => ({ ...x, ...rewardsMeta.get(x.id) })) })),
    }));
    return { events: decorated, growthFunds, inviteEvents };
}

function decorateTableOrder(order: any, nowMs: number): any {
    const checkoutAt = toNum(order?.checkout_at_ms);
    const mainDish = cfg.getRestaurantDish(toNum(order?.main_dish_id));
    const sideDish = cfg.getRestaurantDish(toNum(order?.side_dish_id));
    return {
        orderId: toNum(order?.order_id),
        placeId: toNum(order?.place_id),
        clientOrderId: toNum(order?.client_order_id),
        mainDishId: toNum(order?.main_dish_id),
        sideDishId: toNum(order?.side_dish_id),
        mainDishName: mainDish?.name || (toNum(order?.main_dish_id) ? `菜品 #${toNum(order?.main_dish_id)}` : ''),
        sideDishName: sideDish?.name || (toNum(order?.side_dish_id) ? `菜品 #${toNum(order?.side_dish_id)}` : ''),
        createdAtMs: toNum(order?.created_at_ms),
        checkoutAtMs: checkoutAt,
        remainSec: checkoutAt > 0 ? Math.max(0, Math.ceil((checkoutAt - nowMs) / 1000)) : 0,
        status: toNum(order?.order_id) === 0 ? 'pending' : checkoutAt > 0 && checkoutAt <= nowMs + 1000 ? 'checkout' : 'dining',
    };
}

function buildTableViews(restaurant: any, nowMs: number): any {
    const furnitures = Array.isArray(restaurant?.layout?.furnitures) ? restaurant.layout.furnitures : [];
    const tables = furnitures
        .filter((row: any) => {
            const config = cfg.getRestaurantFurniture(toNum(row?.item_id));
            return config?.furniture_type === '桌椅' || toNum(row?.item_id) === 18010001;
        })
        .map((row: any) => ({
            instanceId: toNum(row?.instance_id),
            itemId: toNum(row?.item_id),
            zoneId: toNum(row?.placement?.zone_id),
            x: toNum(row?.placement?.position_x),
            y: toNum(row?.placement?.position_y),
            direction: toNum(row?.placement?.direction),
            level: toNum(row?.level) || 1,
        }))
        .sort((a: any, b: any) => a.y - b.y || a.x - b.x || a.instanceId - b.instanceId)
        .map((table: any, index: number) => ({ ...table, tableNo: index + 1, order: null }));
    const orders = Array.isArray(restaurant?.open_orders)
        ? [...restaurant.open_orders].sort((a: any, b: any) => toNum(a?.place_id) - toNum(b?.place_id))
        : [];
    const extraOrders: any[] = [];
    orders.forEach((order: any, index: number) => {
        const view = decorateTableOrder(order, nowMs);
        const table = tables[index];
        if (table) {
            table.order = view;
            table.status = view.status === 'checkout' ? 'checkout' : view.status === 'pending' ? 'pending' : 'dining';
        } else {
            extraOrders.push(view);
        }
    });
    for (const table of tables) {
        if (!table.order) table.status = 'empty';
    }
    const xs = tables.map((t: any) => t.x);
    const ys = tables.map((t: any) => t.y);
    return {
        tables,
        extraOrders,
        stats: {
            total: tables.length,
            occupied: tables.filter((t: any) => t.status === 'dining' || t.status === 'pending').length,
            checkout: tables.filter((t: any) => t.status === 'checkout').length,
            empty: tables.filter((t: any) => t.status === 'empty').length,
        },
        bounds: tables.length ? {
            minX: Math.min(...xs), maxX: Math.max(...xs),
            minY: Math.min(...ys), maxY: Math.max(...ys),
        } : null,
    };
}

async function getOverviewData(): Promise<any> {
    const restaurant = await getRestaurantRaw();
    if (!restaurant) return { exists: false, status: 0, serverTime: getServerTimeSec() };
    const [recipe, employ, study, events, friends, bag] = await Promise.all([
        safe(getRecipeRaw, null),
        safe(getEmployRaw, null),
        safe(getStudyRaw, null),
        safe(getActivityTaskEvents, []),
        safe(getFriendsPlain, []),
        safe(() => warehouse.getBag(), null),
    ]);
    const bagItems = bag ? warehouse.getBagItems(bag) : [];
    const itemCount = (id: number) => bagItems.filter((item: any) => toNum(item.id) === id)
        .reduce((sum: number, item: any) => sum + toNum(item.count), 0);
    const assetIds = [1034, 1036, 1035, 1004];
    const assets = assetIds.map(id => ({
        id, name: String(getItemById(id)?.name || ''), count: itemCount(id), image: String(getItemImageById(id) || ''),
    }));
    const profile = restaurant.profile || {};
    const level = toNum(profile.level);
    const serverTime = getServerTimeSec();
    const r = plain('Restaurant', restaurant);
    const tableViews = buildTableViews(restaurant, serverTime * 1000);
    return {
        exists: true,
        status: toNum(restaurant.status),
        serverTime,
        restaurant: r,
        tables: tableViews.tables,
        extraOrders: tableViews.extraOrders,
        tableStats: tableViews.stats,
        tableBounds: tableViews.bounds,
        profile: {
            name: String(profile.name || ''),
            level,
            exp: toNum(profile.exp),
            nextExp: toNum(cfg.getRestaurantLevelInfo(level + 1)?.exp),
            currentExp: toNum(cfg.getRestaurantLevelInfo(level)?.exp),
            cuisineId: toNum(recipe?.cuisine_id ?? r.cuisine_id),
            cuisineName: cfg.getRestaurantCuisine(toNum(recipe?.cuisine_id ?? r.cuisine_id))?.name || '',
            characterId: toNum(profile.character_id),
            levelInfo: levelInfo(level),
            employeeLimit: toNum(levelInfo(level).employee_limit),
            baseWagePerHour: toNum(levelInfo(level).base_wage_per_hour),
        },
        recipe: recipe ? {
            cuisineId: toNum(recipe.cuisine_id),
            cuisineName: cfg.getRestaurantCuisine(toNum(recipe.cuisine_id))?.name || '',
            research: recipeList(recipe),
            dishes: dishCatalog(recipe),
        } : null,
        employ: employ ? plain('GetEmployOverviewResponse', employ) : null,
        study: study ? plain('GetStudyDispatchesReply', study).records || [] : study,
        events: events.length,
        friendsCount: friends.filter((friend: any) => friend.restaurant).length,
        dishes: dishCatalog(recipe || { recipes: {} }),
        staffs: plain('Restaurant', restaurant).staffs || [],
        assets,
    };
}

async function getUsableItems(): Promise<any[]> {
    const reply = await warehouse.getBag();
    const bag = warehouse.getBagItems(reply);
    const useConfig = new Map<number, any>();
    for (const row of list(cfg.getRestaurantItemUseConfigs())) if (String(row.scene || '').includes('餐厅')) useConfig.set(toNum(row.item_id), row);
    return bag.map((item: any) => {
        const id = toNum(item.id);
        const config = useConfig.get(id);
        if (!config) return null;
        return {
            itemId: id, count: toNum(item.count), name: String(getItemById(id)?.name || cfg.getRestaurantIngredient(id)?.name || `道具 #${id}`),
            image: String(getItemImageById(id) || ''), useId: toNum(config.id), effect: String(config.effect || ''),
            scene: String(config.scene || ''),
        };
    }).filter(Boolean);
}

async function getPage(page: string): Promise<any> {
    return inScene(async () => {
        switch (page) {
            case 'overview': return getOverviewData();
            case 'recipes': return getRecipesData();
            case 'staff': return getStaffData();
            case 'build': return getBuildData();
            case 'study': return getStudyData();
            case 'events': return getEventsData();
            case 'items': return { items: await getUsableItems() };
            case 'tasks': return tasksService.getTasksData();
            default: throw Object.assign(new Error('未知餐厅页面'), { code: 'INVALID_PAGE' });
        }
    });
}

module.exports = {
    getRestaurantRaw, getRecipeRaw, getEmployRaw, getStudyRaw, getStaffCandidatesRaw,
    getBuilderRaw, getActivityTaskEvents, getFriendsRaw, getFriendsPlain,
    getOverviewData, getRecipesData, getStaffData, getBuildData, getStudyData, getEventsData, getUsableItems, getPage, getGrowthFundEvents, getInviteGiftEvents,
    flattenActivityGroups, taskEventsFromReply, decorateDish, recipeList, plain, list, ms, toNum, cfg, errText,
};
