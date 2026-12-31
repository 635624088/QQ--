export {};

const { types } = require('../../utils/proto');
const { rpc, rpcActivity, inScene, isUnlocked } = require('./transport');
const { getServerTimeSec, toNum, toLong, log } = require('../../utils/utils');
const { sendMsgAsync, getUserState } = require('../../utils/network');
const { CONFIG } = require('../../config/config');
const { getKnownFriendGids } = require('../../models/store');
const {
    QQ_FRIEND_LIST_BATCH_SIZE,
    normalizeFriendGids,
    dedupeFriendsByGid,
    syncKnownFriendGidsFromRecentVisitors,
} = require('../friend/gid-manager');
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

/**
 * 拉取餐厅场景（scene=3）的好友名单。
 *
 * QQ 区与微信区接口不同：QQ 的 FriendService.GetAll 会直接报 1000020 请求参数错误，
 * 必须先有好友 gid 列表，再分批调用 GetGameFriends 逐批取详情；
 * 微信区仍走 GetAll 全量拉取。
 */
async function fetchRestaurantFriendsReply(toPlain: boolean): Promise<any[]> {
    const mapReply = (reply: any) => {
        if (!toPlain) return filterValidFriends(reply);
        const plainReply = types.GetAllFriendsReply.toObject(reply, { longs: Number, enums: Number, defaults: true, arrays: true, objects: true });
        return filterValidFriends(plainReply);
    };
    const finalize = (rawFriends: any[]) => dedupeFriendsByGid(rawFriends);
    if (CONFIG.platform === 'qq') {
        const selfGid = toNum(getUserState()?.gid);
        let gids = normalizeFriendGids(getKnownFriendGids()).filter((gid: number) => gid !== selfGid);
        if (!gids.length) {
            // 好友 gid 库为空时，先从最近访客同步一批再重试。
            await safe(() => syncKnownFriendGidsFromRecentVisitors(false, 'low'), undefined);
            gids = normalizeFriendGids(getKnownFriendGids()).filter((gid: number) => gid !== selfGid);
        }
        if (!gids.length) return [];
        const rows: any[] = [];
        for (let i = 0; i < gids.length; i += QQ_FRIEND_LIST_BATCH_SIZE) {
            const batch = gids.slice(i, i + QQ_FRIEND_LIST_BATCH_SIZE);
            const body = types.GetGameFriendsRequest.encode(types.GetGameFriendsRequest.create({
                gids: batch.map((gid: number) => toLong(gid)),
                global_scene_id: 3,
            })).finish();
            const { body: replyBody } = await sendMsgAsync('gamepb.friendpb.FriendService', 'GetGameFriends', body);
            const reply = types.GetAllFriendsReply.decode(replyBody);
            rows.push(...mapReply(reply));
        }
        return finalize(rows);
    }
    const body = types.GetAllFriendsRequest.encode(types.GetAllFriendsRequest.create({ global_scene_id: 3 })).finish();
    const { body: replyBody } = await sendMsgAsync('gamepb.friendpb.FriendService', 'GetAll', body);
    const reply = types.GetAllFriendsReply.decode(replyBody);
    return finalize(mapReply(reply));
}

async function getFriendsRaw(): Promise<any[]> {
    return fetchRestaurantFriendsReply(false);
}

async function getFriendsPlain(): Promise<any[]> {
    return fetchRestaurantFriendsReply(true);
}

function levelInfo(level: number) {
    return cfg.getRestaurantLevelInfo(level) || {};
}

/**
 * 把 RecipeProgressOverview.recipes 展开为 [{ dishId, progress }]。
 *
 * 服务端把 dish_id 放在 map 的「键」上，value.dish_id 只是可选的冗余字段。
 * protobufjs 在 keepCase 下解析 int64 映射键时，会把键退化成「8 字节小端原始字节串」
 * （例如 1001 被解成 "\xE9\x03\x00\x00\x00\x00\x00\x00"），直接用键会得到 NaN；
 * 而只读 value.dish_id 又会在服务端留 0 时丢失整道菜 —— 两者都会让面板显示「未解锁」。
 * 这里兼容三种键形态，并以键为权威；键与 value.dish_id 冲突的行直接丢弃，避免错配。
 */
function decodeInt64MapKey(key: any): number {
    if (typeof key === 'number' && Number.isFinite(key)) return key;
    if (typeof key !== 'string' || key.length === 0) return 0;
    if (/^\d+$/.test(key)) return Number(key);
    const buf = Buffer.from(key, 'binary');
    if (buf.length >= 8) {
        const lo = buf.readUInt32LE(0);
        const hi = buf.readInt32LE(4);
        const value = hi * 0x100000000 + (lo >>> 0);
        if (Number.isFinite(value) && value > 0) return value;
    }
    const n = Number(key);
    return Number.isFinite(n) ? n : 0;
}

function recipeEntries(overview: any): Array<{ dishId: number; progress: any }> {
    const recipes = overview?.recipes;
    if (!recipes) return [];
    const out: Array<{ dishId: number; progress: any }> = [];
    const seen = new Set<number>();
    const push = (dishId: number, progress: any) => {
        if (!Number.isSafeInteger(dishId) || dishId <= 0 || seen.has(dishId)) return;
        seen.add(dishId);
        out.push({ dishId, progress });
    };
    if (Array.isArray(recipes)) {
        // 极少数情况按 repeated 下发；此时只能依赖 value.dish_id。
        for (const p of recipes) push(toNum(p?.dish_id), p);
        return out;
    }
    for (const [key, p] of Object.entries(recipes as Record<string, any>)) {
        if (!p) continue;
        const idFromKey = decodeInt64MapKey(key);
        const idFromValue = toNum((p as any)?.dish_id);
        if (idFromKey > 0 && idFromValue > 0 && idFromValue !== idFromKey) continue;
        push(idFromKey > 0 ? idFromKey : idFromValue, p);
    }
    return out;
}

function recipeList(overview: any): any[] {
    // 统一成带正确 dish_id 的行，供研发/偷师/熟练度/试配等逻辑按 row.dish_id 匹配。
    return recipeEntries(overview).map((entry) => {
        const row: any = entry.progress;
        if (!row || typeof row !== 'object') return null;
        if (toNum(row.dish_id) === entry.dishId) return row;
        try {
            row.dish_id = entry.dishId;
            return row;
        } catch {
            return { ...row, dish_id: entry.dishId };
        }
    }).filter(Boolean);
}

function decorateDish(row: any, progress?: any, restaurantLevel = 0) {
    const idle = cfg.getRestaurantDish(toNum(row?.dish_id));
    // 配餐（dish_type=配餐，190xxxx）不通过试配/研发解锁：服务端 recipe_state 恒为 0，
    // 真正的解锁条件是 cond 里的餐厅等级（如「餐厅等级:10」），达标即可直接上架。
    // 这里按餐厅等级换算成与主餐一致的状态（2=已解锁可上架，3=等级不足），避免面板全显示未解锁。
    const isSide = idle?.dish_type === '配餐';
    const requiredLevel = toNum(String(idle?.cond || '').match(/餐厅等级\s*[:：]\s*(\d+)/)?.[1] || 0);
    const levelUnlocked = isSide ? (requiredLevel > 0 && restaurantLevel >= requiredLevel) : undefined;
    const state = isSide ? (levelUnlocked ? 2 : 3) : (progress ? toNum(progress.recipe_state) : 0);
    return {
        dishId: toNum(row?.dish_id), name: idle?.name || `菜品 #${toNum(row?.dish_id)}`, type: idle?.dish_type || '',
        cuisineId: toNum(idle?.cuisine_id), description: idle?.description || '', exp: toNum(idle?.exp),
        diningTime: toNum(idle?.dining_time), cookTime: toNum(idle?.cook_time), cond: idle?.cond || '',
        buyPrice: idle?.buy_price || '', sellPrice: idle?.sell_price || '', researchCost: idle?.research_cost || '',
        proficiencyCap: toNum(idle?.proficiency_cap), recipeState: state, proficiency: toNum(progress?.proficiency),
        requiredLevel, levelUnlocked,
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

function dishCatalog(overview: any, restaurantLevel = 0) {
    const progressMap = new Map<number, any>();
    for (const p of recipeList(overview)) progressMap.set(toNum(p.dish_id), p);
    return cfg.dishes.map((row: any) => decorateDish(row, progressMap.get(toNum(row.dish_id)), restaurantLevel));
}

async function getRecipesData(): Promise<any> {
    const [overview, restaurant] = await Promise.all([getRecipeRaw(), safe(getRestaurantRaw, null)]);
    const restaurantLevel = toNum(restaurant?.profile?.level);
    return {
        overview: plain('RecipeProgressOverview', overview),
        slots: restaurant?.dish_slots ? plain('DishSlots', restaurant.dish_slots) : { main_slot: [], side_slot: [] },
        cuisineId: toNum(overview?.cuisine_id),
        cuisine: cfg.getRestaurantCuisine(toNum(overview?.cuisine_id)) || null,
        cuisineChangesUsed: toNum(overview?.cuisine_changes_used),
        settings: overview?.settings || null,
        restaurantLevel,
        dishes: dishCatalog(overview, restaurantLevel),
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

/**
 * 餐厅四币体系：美食金币(1034) / 厨师券(1036) / 时钟券(1035) / 钻石(1004)。
 *
 * 优先读餐厅场景（scene=3）的背包；钻石为农牧餐共用货币，场景背包里没有时
 * 回退到农场背包，并缓存 30 秒避免每次都额外补拉一次背包。
 */
const DIAMOND_CACHE_TTL_MS = 30_000;
let cachedDiamondBalance: { value: number; fetchedAt: number } | null = null;

function extractRestaurantCurrencies(items: any[]): { foodCoin: number; chefTicket: number; clockSeconds: number; diamond: number; seenIds: Set<number> } {
    let foodCoin = 0;
    let chefTicket = 0;
    let clockSeconds = 0;
    let diamond = 0;
    const seenIds = new Set<number>();
    for (const item of items) {
        const id = toNum(item?.id ?? item?.item_id);
        const count = toNum(item?.count);
        if (!id) continue;
        seenIds.add(id);
        if (id === 1034) foodCoin += count;
        else if (id === 1036) chefTicket += count;
        else if (id === 1035) clockSeconds += count;
        else if (id === 1004) diamond += count;
    }
    return { foodCoin, chefTicket, clockSeconds, diamond, seenIds };
}

async function readRestaurantCurrencies(scene3Reply?: any): Promise<{ foodCoin: number; chefTicket: number; clockSeconds: number; diamond: number }> {
    const reply = scene3Reply !== undefined ? scene3Reply : await safe(() => rpc('bag', { global_scene_id: 3 }), null);
    const sceneItems = reply
        ? [...(Array.isArray(reply.virtual_items) ? reply.virtual_items : []), ...(Array.isArray(reply.physical_items) ? reply.physical_items : [])]
        : [];
    const primary = extractRestaurantCurrencies(sceneItems);
    if (primary.seenIds.has(1004)) cachedDiamondBalance = { value: primary.diamond, fetchedAt: Date.now() };
    if (!reply || !primary.seenIds.has(1004)) {
        if (reply && cachedDiamondBalance && Date.now() - cachedDiamondBalance.fetchedAt < DIAMOND_CACHE_TTL_MS) {
            return { foodCoin: primary.foodCoin, chefTicket: primary.chefTicket, clockSeconds: primary.clockSeconds, diamond: cachedDiamondBalance.value };
        }
        const farmBag = await safe(() => warehouse.getBag(), null);
        const farmItems = farmBag ? warehouse.getBagItems(farmBag) : [];
        const fallback = extractRestaurantCurrencies(farmItems);
        if (fallback.seenIds.has(1004)) cachedDiamondBalance = { value: fallback.diamond, fetchedAt: Date.now() };
        if (!reply) {
            return { foodCoin: fallback.foodCoin, chefTicket: fallback.chefTicket, clockSeconds: fallback.clockSeconds, diamond: fallback.diamond };
        }
        return {
            foodCoin: primary.seenIds.has(1034) ? primary.foodCoin : fallback.foodCoin,
            chefTicket: primary.seenIds.has(1036) ? primary.chefTicket : fallback.chefTicket,
            clockSeconds: primary.seenIds.has(1035) ? primary.clockSeconds : fallback.clockSeconds,
            diamond: primary.seenIds.has(1004) ? primary.diamond : fallback.diamond,
        };
    }
    return { foodCoin: primary.foodCoin, chefTicket: primary.chefTicket, clockSeconds: primary.clockSeconds, diamond: primary.diamond };
}

/** 读取餐厅场景内某个道具/货币的余额（优先场景背包，回退农场背包）。 */
async function getRestaurantItemBalance(itemId: number): Promise<number> {
    const targetId = toNum(itemId);
    if (!targetId) return 0;
    const reply = await safe(() => rpc('bag', { global_scene_id: 3 }), null);
    if (reply) {
        const all = [
            ...(Array.isArray(reply.virtual_items) ? reply.virtual_items : []),
            ...(Array.isArray(reply.physical_items) ? reply.physical_items : []),
        ];
        const matched = all.filter((item: any) => toNum(item?.id ?? item?.item_id) === targetId);
        if (matched.length) return matched.reduce((sum: number, item: any) => sum + toNum(item?.count), 0);
    }
    try {
        const bag = await warehouse.getBag();
        return warehouse.getBagItems(bag)
            .filter((item: any) => toNum(item.id) === targetId)
            .reduce((sum: number, item: any) => sum + toNum(item.count), 0);
    } catch {
        return 0;
    }
}

async function getOverviewData(): Promise<any> {
    const restaurant = await getRestaurantRaw();
    if (!restaurant) return { exists: false, status: 0, serverTime: getServerTimeSec() };
    const [recipe, employ, study, events, friends, bag, currencies] = await Promise.all([
        safe(getRecipeRaw, null),
        safe(getEmployRaw, null),
        safe(getStudyRaw, null),
        safe(getActivityTaskEvents, []),
        safe(getFriendsPlain, []),
        safe(() => warehouse.getBag(), null),
        safe(() => readRestaurantCurrencies(), { foodCoin: 0, chefTicket: 0, clockSeconds: 0, diamond: 0 }),
    ]);
    const bagItems = bag ? warehouse.getBagItems(bag) : [];
    const itemCount = (id: number) => bagItems.filter((item: any) => toNum(item.id) === id)
        .reduce((sum: number, item: any) => sum + toNum(item.count), 0);
    const assetIds = [1034, 1036, 1035, 1004];
    // 四币余额以餐厅场景背包为准（钻石共用，缺失时已在 readRestaurantCurrencies 内回退）。
    const sceneCount: Record<number, number> = {
        1034: currencies.foodCoin,
        1036: currencies.chefTicket,
        1035: currencies.clockSeconds,
        1004: currencies.diamond,
    };
    const assets = assetIds.map(id => ({
        id, name: String(getItemById(id)?.name || ''),
        count: sceneCount[id] !== undefined ? sceneCount[id] : itemCount(id),
        image: String(getItemImageById(id) || ''),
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
    // 优先读餐厅场景背包（scene=3），道具与使用配置都在餐厅场景里；缺失时回退农场背包。
    const sceneReply = await safe(() => rpc('bag', { global_scene_id: 3 }), null);
    let source: any[] = [];
    if (sceneReply) {
        source = [
            ...(Array.isArray(sceneReply.virtual_items) ? sceneReply.virtual_items : []),
            ...(Array.isArray(sceneReply.physical_items) ? sceneReply.physical_items : []),
        ];
    }
    if (!source.length) {
        const bag = await safe(() => warehouse.getBag(), null);
        source = bag ? warehouse.getBagItems(bag) : [];
    }
    const useConfig = new Map<number, any>();
    for (const row of list(cfg.getRestaurantItemUseConfigs())) if (String(row.scene || '').includes('餐厅')) useConfig.set(toNum(row.item_id), row);
    return source.map((item: any) => {
        const id = toNum(item?.id ?? item?.item_id);
        const config = useConfig.get(id);
        if (!config) return null;
        return {
            itemId: id, count: toNum(item?.count), uid: toNum(item?.uid),
            name: String(getItemById(id)?.name || cfg.getRestaurantIngredient(id)?.name || `道具 #${id}`),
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
    readRestaurantCurrencies, getRestaurantItemBalance,
    flattenActivityGroups, taskEventsFromReply, decorateDish, recipeList, plain, list, ms, toNum, cfg, errText,
};
