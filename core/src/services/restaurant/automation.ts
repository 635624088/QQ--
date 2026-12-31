export {};

const { getAutomation } = require('../../models/store');
const { getServerTimeSec, toNum, log, sleep } = require('../../utils/utils');
const { inScene, rpcActivity, withFriendRestaurant } = require('./transport');
const { execute, executeActivity } = require('./actions');
const service = require('./service');
const warehouse = require('../warehouse');
const cfg = require('../../config/restaurantConfig');
const { getItemById, getShopGoodsById, getShopGoodsByItemId } = require('../../config/gameConfig');
const tasks = require('./tasks');
const mall = require('./mall');

let nextCheckAt = 0;
let lastRunAt = 0;
let lastFinishAt = 0;
let busyUntil = 0;
let busyLoggedAt = 0;
let placementBlockedUntil = 0;
let lastCycleLogAt = 0;
let lastSimulatedOrderAt = 0;
let simulateBackoffUntil = 0;
let lastSimulateWarnAt = 0;
let simulatePlaceCursor = 1;
const SIMULATE_MAX_PLACES = 7;
const SIMULATE_BATCH_SIZE = 4;
const blockedResearch = new Map<number, number>();
const blockedSpeedResearch = new Map<number, number>();
let speedResearchBlockedUntil = 0;
// 鲜花道具（大麦 / 满堂红 / 彩蝶迎宾）
const FLOWER_ITEM_IDS = [6021, 6022, 6023];
const MAX_FRIEND_INTERACT_PER_CYCLE = 3;
const FRIEND_INTERACT_COOLDOWN_MS = 15 * 60_000;
const friendInteractBlocked = new Map<number, number>();
const flowerBlockedDate = new Map<number, string>();
const useTakeoutBlocked = new Map<number, number>();
const studyBlocked = new Map<number, number>();
const studyTuitionBlocked = new Map<number, number>();
const studyEmptyAtLevel = new Map<number, { level: number; expiresAt: number }>();
let studyBlockedNoticeAt = 0;
let studyCursorGid = 0;
let lastStudyHostGid = 0;
const skinBlocked = new Map<number, number>();
const blockedTrial = new Map<number, number>();
// 研发会一次性吃掉大量美食金币（炝黄瓜 40600、凉拌折耳根 21700…），
// 余额要留给补货/装修/雇佣，所以研发只在「扣掉后仍有余量」时才发起。
const RESEARCH_COIN_RESERVE = 5000;
let restaurantLevel = 0;
let restaurantDecorLevel = 0;

const SWITCH_KEYS = [
    'restaurant_auto_orders', 'restaurant_auto_simulate_orders', 'restaurant_auto_restock', 'restaurant_auto_research',
    'restaurant_auto_speed_research', 'restaurant_auto_trial', 'restaurant_auto_study', 'restaurant_auto_staff_claim', 'restaurant_auto_hire',
    'restaurant_auto_use_takeout', 'restaurant_event_claim', 'restaurant_auto_tasks', 'restaurant_auto_daily_gift', 'restaurant_auto_build', 'restaurant_auto_skin', 'restaurant_auto_share',
    'restaurant_auto_clean_social', 'restaurant_auto_trust_check', 'restaurant_auto_friend_interact', 'restaurant_auto_send_flower',
];

/**
 * 动态巡查间隔：在最小值与最大值之间随机取，避免固定节奏被风控识别。
 */
function getCheckIntervalMs(): number {
    const auto: any = getAutomation();
    const min = Math.max(10, Math.min(600, toNum(auto?.restaurant_check_min_seconds) || 20));
    const max = Math.max(min, Math.min(900, toNum(auto?.restaurant_check_max_seconds) || min));
    return min + Math.floor(Math.random() * (max - min + 1));
}

/** 免打扰时段：深夜不进行偷师/送花/蹭饭等社交与消耗型动作，避免掉线与风控。 */
function isQuietNow(): boolean {
    const auto: any = getAutomation();
    if (auto?.restaurant_quiet_enabled === false) return false;
    const parse = (text: string) => {
        const [h, m] = String(text || '').split(':').map(Number);
        return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
    };
    const start = parse(auto?.restaurant_quiet_start || '23:30');
    const end = parse(auto?.restaurant_quiet_end || '07:00');
    if (start === end) return false;
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end);
}

function enabled(key: string): boolean {
    const auto: any = getAutomation();
    // 缺省视为开启：旧账号没有新加的餐厅开关时也自动领取，只有用户明确关闭才停。
    return auto?.[key] !== false;
}

function getRoutineState(): { doneToday: boolean, nextCheckAt: number, lastAt: number, lastFinishAt: number } {
    const auto: any = getAutomation();
    const any = SWITCH_KEYS.some(key => auto?.[key] !== false);
    return { doneToday: !any, nextCheckAt, lastAt: lastRunAt, lastFinishAt };
}

function nextRunAt(): number {
    if (getRoutineState().doneToday) return Number.POSITIVE_INFINITY;
    return nextCheckAt || 0;
}

function isBusyError(error: any): boolean {
    const text = String(error?.message || error || '');
    return text.includes('1020002') || text.includes('网络繁忙') || text.includes('请稍候再试');
}

function noteError(label: string, error: any): void {
    if (isBusyError(error)) {
        busyUntil = Math.max(busyUntil, Date.now() + 30_000);
        if (Date.now() - busyLoggedAt > 60_000) {
            busyLoggedAt = Date.now();
            log('餐厅', '游戏服务器繁忙，暂停餐厅操作 30 秒', { module: 'restaurant', event: 'restaurant_auto', result: 'warn' });
        }
        return;
    }
    log('餐厅', `${label}失败：${error?.message || error}`, { module: 'restaurant', event: label, result: 'error' });
}

// 试配类错误限频：同一道菜的同一类错误 30 分钟内只记一次，避免每轮巡查刷屏。
const trialErrorLoggedAt = new Map<number, { signature: string, at: number }>();
function noteTrialError(dishId: number, error: any): void {
    const signature = trialErrorText(error).slice(0, 200);
    const prev = trialErrorLoggedAt.get(dishId);
    if (prev && prev.signature === signature && Date.now() - prev.at < 30 * 60_000) return;
    trialErrorLoggedAt.set(dishId, { signature, at: Date.now() });
    const dish = cfg.getRestaurantDish(dishId);
    noteError(`试配(${dish?.name || dishId})`, error);
}

function orderWork(restaurant: any) {
    const now = Date.now();
    const open = restaurant?.open_orders || [];
    const orders = open.filter((row: any) => toNum(row.order_id) === 0 && toNum(row.place_id) > 0 && toNum(row.client_order_id) > 0)
        .map((row: any) => ({ place_id: toNum(row.place_id), client_order_id: toNum(row.client_order_id) }));
    const checkouts = open.filter((row: any) => {
        const id = toNum(row.order_id);
        const checkoutAt = toNum(row.checkout_at_ms);
        return id > 0 && checkoutAt > 0 && checkoutAt <= now + 1000;
    }).map((row: any) => toNum(row.order_id));
    return { orders, checkouts };
}

async function autoOrders(restaurant: any): Promise<number> {
    const work = orderWork(restaurant);
    if (!work.orders.length && !work.checkouts.length) return 0;
    await execute('processOrders', { orders: work.orders, checkoutOrderIds: work.checkouts, timestamp: Date.now() });
    return work.orders.length + work.checkouts.length;
}

// 客户端不在线时服务端不会推送顾客下单事件；按餐厅配置模拟顾客到店下单，
// 让无人值守时也能持续产生真实订单、消耗库存并获得经验与美食金币。
// 席位上限跟随大厅实际摆放的桌椅数（最多 7 席），每轮最多补足 4 单以贴合服务端流控窗口。
function tablePlaceCount(restaurant: any): number {
    const furnitures = Array.isArray(restaurant?.layout?.furnitures) ? restaurant.layout.furnitures : [];
    const count = furnitures.filter((row: any) => {
        const config = cfg.getRestaurantFurniture(toNum(row?.item_id));
        return config?.furniture_type === '桌椅' || toNum(row?.item_id) === 18010001;
    }).length;
    return Math.min(SIMULATE_MAX_PLACES, Math.max(1, count));
}

async function autoSimulateOrders(restaurant: any): Promise<number> {
    if (Date.now() < simulateBackoffUntil || Date.now() - lastSimulatedOrderAt < 5000) return 0;
    const maxPlaces = tablePlaceCount(restaurant);
    const open = Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : [];
    if (open.length >= maxPlaces) return 0;
    const occupied = new Set(open.map((row: any) => toNum(row.place_id)));
    const placeIds: number[] = [];
    // 轮转选位：避免流控配额总是被 1~4 号桌吃掉，让 5~7 号也能公平轮到顾客。
    const start = Math.min(Math.max(1, simulatePlaceCursor), maxPlaces);
    for (let offset = 0; offset < maxPlaces && placeIds.length < SIMULATE_BATCH_SIZE; offset++) {
        const place = ((start - 1 + offset) % maxPlaces) + 1;
        if (!occupied.has(place)) placeIds.push(place);
    }
    if (!placeIds.length) return 0;
    simulatePlaceCursor = (placeIds[placeIds.length - 1] % maxPlaces) + 1;
    const ts = Date.now();
    const reply = await execute('processOrders', {
        orders: placeIds.map((place, index) => ({ place_id: place, client_order_id: ts + index })),
        checkoutOrderIds: [],
        timestamp: ts,
    });
    const accepted = Array.isArray(reply?.accepted_orders) ? reply.accepted_orders.length : 0;
    const rejected = Array.isArray(reply?.rejected_orders) ? reply.rejected_orders.length : 0;
    if (accepted) lastSimulatedOrderAt = Date.now();
    if (rejected && !accepted) {
        simulateBackoffUntil = Date.now() + 30_000;
        if (Date.now() - lastSimulateWarnAt > 60_000) {
            lastSimulateWarnAt = Date.now();
            log('餐厅', `模拟顾客下单被拒绝 ${rejected} 单，30 秒后再试`, { module: 'restaurant', event: 'restaurant_simulate', result: 'warn' });
        }
    }
    return accepted;
}

async function autoRestock(restaurant: any, thresholdPercent: number): Promise<number> {
    const slots = [...(restaurant?.dish_slots?.main_slot || []), ...(restaurant?.dish_slots?.side_slot || [])];
    let count = 0;
    for (const slot of slots) {
        if (!slot || slot.unlocked === false || toNum(slot.dish_id) <= 0 || toNum(slot.slot_id) <= 0) continue;
        const capacity = toNum(slot.capacity);
        const remaining = toNum(slot.remaining);
        if (capacity <= 0 || remaining > Math.ceil(capacity * thresholdPercent / 100)) continue;
        const need = Math.max(1, capacity - remaining);
        try {
            await execute('restockDish', { slotId: toNum(slot.slot_id), dishId: toNum(slot.dish_id), count: need });
            count++;
        } catch (error) {
            noteError('补货', error);
        }
    }
    return count;
}

async function autoResearch(): Promise<string> {
    const overview = await service.getRecipeRaw();
    const recipes = service.recipeList(overview);
    const now = Date.now();
    let balance = 0;
    try {
        const bag = await warehouse.getBag();
        for (const item of warehouse.getBagItems(bag)) if (toNum(item.id) === 1034) balance += toNum(item.count);
    } catch {}
    for (const row of recipes) {
        if (toNum(row.recipe_state) !== 1) continue;
        const dishId = toNum(row.dish_id);
        if ((blockedResearch.get(dishId) || 0) > now) continue;
        const dish = cfg.getRestaurantDish(dishId);
        if (!dish) continue;
        const costs = cfg.parseRestaurantCosts(dish.research_cost);
        const cost = costs.find((entry: any) => entry.id === 1034)?.count || 0;
        // 金币护栏：扣掉研发费后要留出运营资金，否则金币被一道高价菜掏空，补货/装修都没钱。
        if (cost > balance - RESEARCH_COIN_RESERVE) continue;
        try {
            const reply = await execute('researchRecipe', { dishId });
            const state = toNum(reply?.recipe?.recipe_state);
            if (state === 4) {
                log('餐厅', `开始研发 ${dish.name}（花费 ${cost} 美食金币）`, { module: 'restaurant', event: 'restaurant_research', result: 'ok' });
                return dish.name;
            }
        } catch (error) {
            blockedResearch.set(dishId, now + 10 * 60_000);
            noteError('研发', error);
        }
    }
    return '';
}

// 研发的前置条件是「试配成功」解锁配方（未试配时研发被拒 1054208 请先试配成功）。
//
// 关键协议事实（2026-12-31 实测定案）：
//   服务端只为 **recipe_state === 1（已解锁可研发）** 的菜接受试配/研发请求。
//   recipe_state === 0 = 未解锁（等级不够 或 不属于当前选中的菜系）→ 试配报
//   1054204「菜品不支持研发」/ 1054203「菜品不存在」。
//   菜品是否可研发由服务端用 recipe_state 直接告知，不要用本地配置的 cond 猜测。
//   （本地 cfg.dishes 是 450 道全量配置，与服务端下发的状态是两个维度。）
//
// 试配算法：服务端回包带 slots[]（每个食材槽是否匹配），按槽位反馈逐步修正猜测，
// 比盲目穷举组合快一个数量级；配合 trial_progress.can_reveal 可直接揭示配方线索。
interface TrialState {
    guess: number[];
    requiredCount: number;
    triedSlots: Set<number>[];
    triedCounts: Set<number>;
}
const trialStates = new Map<number, TrialState>();

function trialCandidates(dish: any): number[] {
    return String(dish?.candidate_ingredients || '')
        .split(/[;，,|]/)
        .map((part: string) => toNum(part))
        .filter((id: number) => id > 0);
}

function trialErrorText(error: any): string {
    return String(error?.code || error?.message || error || '');
}

// 1054204 菜品不支持研发 / 1054203 菜品不存在：该菜当前不可研发，属于「状态性问题」，
// 短时间内重试没有意义（之前每 20 秒重试一次，日志被刷爆）。
function isDishUnsupportedError(error: any): boolean {
    const text = trialErrorText(error);
    return text.includes('1054204') || text.includes('1054203')
        || text.includes('菜品不支持研发') || text.includes('菜品不存在');
}

// 1054209 试配食材种类数错误：需要探测该菜实际需要的食材数。
function isTrialCountError(error: any): boolean {
    const text = trialErrorText(error);
    return text.includes('1054209') || text.includes('试配食材种类数错误');
}

/**
 * 试配一道菜，返回命中的食材组合；未命中返回 null。
 * 用服务端槽位反馈收敛猜测，避免穷举组合。
 */
async function trialDish(dishId: number, dish: any, progress: any): Promise<number[] | null> {
    const pool = trialCandidates(dish);
    if (!pool.length) return null;
    const need = Math.max(1, toNum(dish?.ingredient_count) || 2);
    const maxCount = Math.min(4, pool.length);
    const revealed: number[] = (progress?.trial_progress?.ingredient_ids || [])
        .map((x: any) => toNum(x)).filter((id: number) => id > 0);

    let state = trialStates.get(dishId);
    if (!state || state.requiredCount < 1 || state.requiredCount > maxCount
        || state.guess.length !== state.requiredCount) {
        const k = revealed.length >= 1 && revealed.length <= maxCount
            ? revealed.length
            : Math.min(need, maxCount);
        state = {
            guess: revealed.length >= k ? revealed.slice(0, k) : pool.slice(0, k),
            requiredCount: k,
            triedSlots: Array.from({ length: k }, () => new Set<number>()),
            triedCounts: new Set<number>(),
        };
        trialStates.set(dishId, state);
    }

    let k = state.requiredCount;
    let guess = state.guess;
    for (let attempt = 0; attempt < 8; attempt++) {
        let reply: any;
        try {
            reply = await execute('trialRecipe', { dishId, ingredient_ids: guess });
        } catch (error) {
            if (isTrialCountError(error)) {
                // 食材种类数不对：在 1..maxCount 内探测真实数量。
                state.triedCounts.add(k);
                const order = [2, 3, 4, 1].filter((n: number) => n <= maxCount && !state!.triedCounts.has(n));
                const nextCount = order[0];
                if (!nextCount) { blockedTrial.set(dishId, Date.now() + 30 * 60_000); return null; }
                k = nextCount;
                state.requiredCount = nextCount;
                guess = pool.slice(0, nextCount);
                state.guess = guess;
                state.triedSlots = Array.from({ length: nextCount }, () => new Set<number>());
                continue;
            }
            if (isDishUnsupportedError(error)) {
                // 该菜不可研发（未解锁/非当前菜系）：屏蔽较久，别再每轮重试。
                blockedTrial.set(dishId, Date.now() + 6 * 60 * 60_000);
                noteTrialError(dishId, error);
                return null;
            }
            blockedTrial.set(dishId, Date.now() + 30 * 60_000);
            noteTrialError(dishId, error);
            return null;
        }
        if (reply?.matched) return guess;
        // 达到揭示门槛 → 拿服务端线索食材直接再试一次。
        if (reply?.trial_progress?.can_reveal) {
            let revealedIds: number[] = [];
            try {
                const rev = await execute('revealRecipe', { dishId });
                revealedIds = (rev?.ingredient_ids || []).map((x: any) => toNum(x)).filter((id: number) => id > 0);
            } catch {
                const fresh = await service.getRecipeRaw();
                const row = service.recipeList(fresh).find((item: any) => toNum(item.dish_id) === dishId);
                revealedIds = (row?.trial_progress?.ingredient_ids || []).map((x: any) => toNum(x)).filter((id: number) => id > 0);
            }
            if (revealedIds.length >= 1 && revealedIds.length <= maxCount) {
                k = revealedIds.length;
                state.requiredCount = k;
                guess = revealedIds.slice(0, k);
                state.guess = guess;
                state.triedSlots = Array.from({ length: k }, () => new Set<number>());
                continue;
            }
            blockedTrial.set(dishId, Date.now() + 15 * 60_000);
            return null;
        }
        // 按槽位反馈修正：命中的槽位固定，未命中的槽位换一个候选。
        const slots = Array.isArray(reply?.slots) ? reply.slots : [];
        const used = new Set<number>();
        const nextGuess: number[] = new Array(k).fill(0);
        for (let i = 0; i < k; i++) {
            const cur = guess[i];
            if (slots[i]?.match) { nextGuess[i] = cur; used.add(cur); state.triedSlots[i].add(cur); }
        }
        for (let i = 0; i < k; i++) {
            if (nextGuess[i]) continue;
            state.triedSlots[i].add(guess[i]);
            const next = pool.find((c: number) => !used.has(c) && !state!.triedSlots[i].has(c));
            nextGuess[i] = next || guess[i];
            used.add(nextGuess[i]);
        }
        if (nextGuess.every((value: number, index: number) => value === guess[index])) {
            // 没有可推进的猜测了，本轮放弃（下一轮换个起点重来）。
            blockedTrial.set(dishId, Date.now() + 60_000);
            return null;
        }
        guess = nextGuess;
        state.guess = guess;
        await sleep(250);
    }
    return null;
}

async function autoTrial(): Promise<string> {
    const overview = await service.getRecipeRaw();
    const recipes = service.recipeList(overview);
    const now = Date.now();
    // 已有菜品正在研发时直接跳过，避免重复试菜与触发 1054218。
    if (recipes.some((row: any) => toNum(row?.recipe_state) === 4 || toNum(row?.research_progress?.end_at_ms) > now)) {
        return '';
    }
    for (const progress of recipes) {
        // 只处理服务端明确标记「可研发」的菜（recipe_state === 1）。
        // state=0 是未解锁（等级不够或非当前菜系），试配必然被拒（1054204/1054203）。
        if (toNum(progress?.recipe_state) !== 1) continue;
        const dishId = toNum(progress?.dish_id);
        if (!dishId) continue;
        if ((blockedTrial.get(dishId) || 0) > now) continue;
        const dishRow = cfg.getRestaurantDish(dishId);
        if (!dishRow) continue;
        const dish = service.decorateDish(dishRow, progress);
        const matched = await trialDish(dishId, dishRow, progress);
        if (!matched) continue;
        // 命中配方立即研发；研发失败只屏蔽研发，不影响已解锁的配方。
        log('餐厅', `试配命中 ${dish.name}（${matched.join('+')}），开始研发`, { module: 'restaurant', event: 'restaurant_trial', result: 'ok' });
        trialStates.delete(dishId);
        // 研发要花美食金币：余额不足时只保留已解锁的配方，等金币够了由 autoResearch 接手。
        const researchCost = cfg.parseRestaurantCosts(cfg.getRestaurantDish(dishId)?.research_cost)
            .find((entry: any) => entry.id === 1034)?.count || 0;
        const coinBalance = await getItemBalance(1034);
        if (researchCost > coinBalance - RESEARCH_COIN_RESERVE) {
            log('餐厅', `${dish.name} 配方已解锁，但美食金币不足（需 ${researchCost}，余 ${coinBalance}），暂缓研发`, {
                module: 'restaurant', event: 'restaurant_research', result: 'warn',
            });
            return String(dish.name || dishId);
        }
        try {
            await execute('researchRecipe', { dishId });
            return String(dish.name || dishId);
        } catch (error) {
            blockedResearch.set(dishId, Date.now() + 30 * 60_000);
            noteError(`研发(${dish.name})`, error);
            return String(dish.name || dishId);
        }
    }
    return '';
}

// ============ 偷师（进入好友餐厅场景 → 派驻 → 结学费 → 召回） ============

function errorText(error: any): string {
    return String(error?.code || error?.message || error || '');
}

function isStudyAlreadyDispatchedError(error: any): boolean {
    const text = errorText(error);
    return text.includes('1054108') || text.includes('已派驻') || text.includes('正在学艺');
}

function isStudyTuitionPendingError(error: any): boolean {
    const text = errorText(error);
    return text.includes('1054111') || text.includes('待缴学费') || text.includes('未缴纳学费');
}

function isStudyHostUnavailableError(error: any): boolean {
    const text = errorText(error);
    return text.includes('1054114') || text.includes('不在对方餐厅') || text.includes('无法进入');
}

function isNonMutualFriendError(error: any): boolean {
    const text = errorText(error);
    return text.includes('1054102') || text.includes('非双向好友') || text.includes('已拉黑');
}

function isInsufficientFoodCoinError(error: any): boolean {
    const text = errorText(error);
    return text.includes('1000019') || text.includes('美食金币不足');
}

/**
 * 结清偷师学费并召回。
 * 学费可能需要消耗钻石（1004），这种情况一律不自动扣，改为提示用户手动确认。
 */
async function settleStudyTuition(record: any): Promise<string> {
    const dispatchId = toNum(record?.dispatch_id);
    if (!dispatchId) return '';
    const now = Date.now();
    if ((studyTuitionBlocked.get(dispatchId) || 0) > now) return '';
    const tuitionId = toNum(record?.tuition?.id);
    const tuitionCount = toNum(record?.tuition?.count);
    // 严禁自动消耗钻石结学费，交由用户手动确认。
    if (tuitionId === 1004 && tuitionCount > 0) {
        studyTuitionBlocked.set(dispatchId, now + 6 * 60 * 60_000);
        log('餐厅', `偷师待缴学费需消耗钻石 ×${tuitionCount}，已拦截自动扣钻，请到「餐厅 → 好友与偷师」手动确认`, {
            module: 'restaurant', event: 'restaurant_study', result: 'warn',
        });
        return '';
    }
    try {
        await execute('payStudyTuition', { dispatchId });
        studyTuitionBlocked.delete(dispatchId);
        log('餐厅', '偷师学费已结清', { module: 'restaurant', event: 'restaurant_study', result: 'ok' });
        return '完成偷师';
    } catch (error: any) {
        if (isBusyError(error)) { noteError('结清偷师学费', error); return ''; }
        if (isInsufficientFoodCoinError(error)) {
            studyTuitionBlocked.set(dispatchId, now + 30 * 60_000);
            log('餐厅', '美食金币不足，暂缓自动结清偷师学费（30 分钟后重试）', { module: 'restaurant', event: 'restaurant_study', result: 'warn' });
            return '';
        }
        if (!isStudyTuitionPendingError(error)) {
            studyTuitionBlocked.set(dispatchId, now + 30 * 60_000);
            noteError('结清偷师学费', error);
            return '';
        }
    }
    // 服务端要求先召回再结算时，做一次降级尝试。
    try {
        await execute('recallStudy', { dispatchId });
        studyTuitionBlocked.delete(dispatchId);
        log('餐厅', '偷师已召回结业', { module: 'restaurant', event: 'restaurant_study', result: 'ok' });
        return '完成偷师';
    } catch (error: any) {
        if (isBusyError(error)) { noteError('召回偷师', error); return ''; }
        if (isStudyTuitionPendingError(error)) {
            studyTuitionBlocked.set(dispatchId, now + 30 * 60_000);
            log('餐厅', '偷师存在待缴学费阻塞（1054111），已暂停自动重试 30 分钟', { module: 'restaurant', event: 'restaurant_study', result: 'warn' });
            return '';
        }
        studyTuitionBlocked.set(dispatchId, now + 30 * 60_000);
        noteError('召回偷师', error);
        return '';
    }
}

/**
 * 自动加速研发：研发中的菜品（recipe_state=4）用加速道具缩短等待。
 * 加速会消耗道具/金币，因此该策略默认关闭，由用户在策略页显式开启。
 */
async function autoSpeedResearch(): Promise<string> {
    if (Date.now() < speedResearchBlockedUntil) return '';
    const overview = await service.getRecipeRaw();
    const rows = service.recipeList(overview);
    const now = Date.now();
    for (const row of rows) {
        if (toNum(row?.recipe_state) !== 4) continue;
        const dishId = toNum(row?.dish_id);
        if (!dishId || (blockedSpeedResearch.get(dishId) || 0) > now) continue;
        const endAt = toNum(row?.research_progress?.end_at_ms);
        if (!(endAt > now)) continue;
        try {
            const reply = await execute('speedUpResearch', { dishId, count: 1 });
            const name = cfg.getRestaurantDish(dishId)?.name || String(dishId);
            const costs = (Array.isArray(reply?.costs) ? reply.costs : [])
                .filter((c: any) => toNum(c?.count) > 0)
                .map((c: any) => `${getItemById(toNum(c.id))?.name || `物品 #${toNum(c.id)}`}×${toNum(c.count)}`)
                .join('、');
            log('餐厅', `自动加速研发：${name}${costs ? `（消耗 ${costs}）` : ''}`, { module: 'restaurant', event: 'restaurant_speed_research', result: 'ok' });
            return name;
        } catch (error: any) {
            blockedSpeedResearch.set(dishId, now + 30 * 60_000);
            const text = String(error?.message || error || '');
            if (text.includes('不足') || text.includes('未解锁') || text.includes('未开启') || text.includes('上限')) {
                speedResearchBlockedUntil = now + 30 * 60_000;
                log('餐厅', '研发加速道具不足，暂停自动加速研发 30 分钟', { module: 'restaurant', event: 'restaurant_speed_research', result: 'warn' });
            } else {
                noteError('研发加速', error);
            }
            return '';
        }
    }
    return '';
}

async function autoStudy(): Promise<string> {
    const dispatchReply = await execute('getStudyDispatches');
    const records = Array.isArray(dispatchReply?.records) ? dispatchReply.records : [];
    // ① 有进行中的偷师：等待它完成，不要重复派驻（服务端也会以 1054108 拒绝）。
    if (records.some((row: any) => toNum(row.state) === 1)) return '';
    // ② 有已完成待结算的：先结学费再召回。
    const done = records.find((row: any) => toNum(row.state) === 2);
    if (done) return await settleStudyTuition(done);
    // ③ 派驻新的偷师。
    const friends = await service.getFriendsPlain();
    if (!friends.length) return '';
    const now = Date.now();
    let startIndex = 0;
    if (studyCursorGid > 0) {
        const idx = friends.findIndex((item: any) => toNum(item?.gid) === studyCursorGid);
        if (idx >= 0) startIndex = (idx + 1) % friends.length;
    }
    for (let step = 0; step < friends.length; step++) {
        const friend = friends[(startIndex + step) % friends.length];
        if (!friend?.restaurant?.study?.can_study) continue;
        const hostGid = toNum(friend.gid);
        if (!hostGid) continue;
        // 服务端不允许连续两次在同一个好友处偷师（1054108），本轮先跳过上次的好友。
        if (lastStudyHostGid > 0 && hostGid === lastStudyHostGid) continue;
        if ((studyBlocked.get(hostGid) || 0) > now) continue;
        const friendLevel = toNum(friend?.restaurant?.restaurant?.level);
        const emptyMark = studyEmptyAtLevel.get(hostGid);
        if (emptyMark && emptyMark.expiresAt > now && (friendLevel <= 0 || friendLevel <= emptyMark.level)) continue;
        studyCursorGid = hostGid;
        try {
            // 必须先进入对方餐厅场景，否则服务端拒绝读取可偷师菜品（1054114）。
            const dispatched = await withFriendRestaurant(hostGid, 0, async () => {
                const reply = await execute('getStudyCandidates', { hostGid, hostType: 0 });
                const candidates = (Array.isArray(reply?.candidates) ? reply.candidates : [])
                    .filter((row: any) => toNum(row.dish_id) > 0 && toNum(row.total_proficiency) < toNum(row.proficiency_cap))
                    .sort((a: any, b: any) => (toNum(b.proficiency_cap) - toNum(b.total_proficiency))
                        - (toNum(a.proficiency_cap) - toNum(a.total_proficiency)));
                const candidate = candidates[0];
                if (!candidate) return null;
                await execute('dispatchStudy', { hostGid, dishId: toNum(candidate.dish_id), hostType: 0 });
                return candidate;
            });
            if (!dispatched) {
                // 该好友当前没有可偷师的菜，短期内不必再探。
                studyEmptyAtLevel.set(hostGid, { level: friendLevel, expiresAt: Date.now() + 30 * 60_000 });
                continue;
            }
            studyEmptyAtLevel.delete(hostGid);
            lastStudyHostGid = hostGid;
            const dish = cfg.getRestaurantDish(toNum(dispatched.dish_id));
            log('餐厅', `开始偷师 ${dish?.name || dispatched.dish_id}（${friend.name || hostGid}）`, { module: 'restaurant', event: 'restaurant_study', result: 'ok' });
            return dish?.name || String(dispatched.dish_id);
        } catch (error: any) {
            if (isBusyError(error)) { noteError('偷师', error); return ''; }
            if (isStudyAlreadyDispatchedError(error)) return '';
            if (isStudyTuitionPendingError(error)) {
                studyBlockedNoticeAt = Date.now();
                log('餐厅', '存在待缴学费的偷师记录（1054111），暂缓自动派驻偷师', { module: 'restaurant', event: 'restaurant_study', result: 'warn' });
                return '';
            }
            if (isNonMutualFriendError(error)) {
                studyBlocked.set(hostGid, Date.now() + 6 * 60 * 60_000);
                continue;
            }
            if (isStudyHostUnavailableError(error)) {
                studyBlocked.set(hostGid, Date.now() + 30 * 60_000);
                if (Date.now() - studyBlockedNoticeAt > 10 * 60_000) {
                    studyBlockedNoticeAt = Date.now();
                    log('餐厅', '部分好友餐厅暂时无法进入，已跳过（稍后重试）', { module: 'restaurant', event: 'restaurant_study', result: 'none' });
                }
                continue;
            }
            studyBlocked.set(hostGid, Date.now() + 10 * 60_000);
            noteError('偷师', error);
        }
    }
    return '';
}

/** 自动清理自家餐厅的社交物品与垃圾。 */
async function autoCleanSocial(restaurant: any): Promise<number> {
    let total = 0;
    const items = Array.isArray(restaurant?.social?.social_items) ? restaurant.social.social_items : [];
    const ids = items.map((row: any) => toNum(row?.instance_id)).filter((id: number) => id > 0);
    if (ids.length) {
        const reply = await execute('cleanSocialItems', { instanceIds: ids });
        const cleaned = toNum(reply?.cleaned_count) || ids.length;
        total += cleaned;
        log('餐厅', `自动清理餐厅社交物品 ×${cleaned}`, { module: 'restaurant', event: 'restaurant_clean_social', result: 'ok' });
    }
    // 清理自家垃圾前先确认服务端允许，避免无权清理时每轮空撞报错。
    const trashes = Array.isArray(restaurant?.social?.trashes) ? restaurant.social.trashes : [];
    const trashIds = trashes.map((row: any) => toNum(row?.trash_id)).filter((id: number) => id > 0);
    if (trashIds.length && restaurant?.social?.can_clean_trash === true) {
        const reply = await execute('cleanTrash', { hostGid: 0, trashIds });
        const cleaned = toNum(reply?.cleaned_count) || trashIds.length;
        total += cleaned;
        log('餐厅', `自动清理自家餐厅垃圾 ×${cleaned}`, { module: 'restaurant', event: 'restaurant_clean_social', result: 'ok' });
    }
    return total;
}

/**
 * 自动应答员工信任检查：只回应对方已发起、接收方尚未选择的检查，
 * 按服务端下发的 outcomes 收益表选择对接收方最有利的选项，不主动发起、不耗道具。
 */
async function autoTrustCheck(): Promise<number> {
    let overview: any;
    try {
        overview = await execute('getEmployOverview');
    } catch (error) {
        noteError('信任检查应答', error);
        return 0;
    }
    const active = Array.isArray(overview?.employee_state?.active) ? overview.employee_state.active : [];
    const nowSec = Math.floor(Date.now() / 1000);
    let handled = 0;
    for (const emp of active) {
        const employmentId = toNum(emp?.employment_id);
        if (!employmentId) continue;
        const checks = Array.isArray(emp?.trust_checks) ? emp.trust_checks : [];
        for (const check of checks) {
            const checkId = toNum(check?.check_id);
            if (!checkId) continue;
            if (check?.has_unread_result) {
                try { await execute('trustCheckMarkViewed', { employmentId, checkId }); } catch { /* 忽略已读失败 */ }
            }
            const senderOption = toNum(check?.sender_option);
            const receiverOption = toNum(check?.receiver_option);
            if (!senderOption || receiverOption > 0) continue;
            const deadlineAt = toNum(check?.deadline_at);
            if (deadlineAt > 0 && deadlineAt <= nowSec) continue;
            let bestOption = 0;
            let bestScore = -Infinity;
            for (const outcome of (Array.isArray(check?.outcomes) ? check.outcomes : [])) {
                if (toNum(outcome?.sender_option) !== senderOption) continue;
                const option = toNum(outcome?.receiver_option);
                if (option <= 0) continue;
                const result = outcome?.result || {};
                const win = toNum(result.receiver_win);
                const lose = toNum(result.receiver_lose);
                const score = (win - lose) * 1_000_000 + win;
                if (score > bestScore) { bestScore = score; bestOption = option; }
            }
            if (!bestOption) continue;
            try {
                await execute('trustCheckDecide', { employmentId, checkId, option: bestOption });
                handled++;
                log('餐厅', `信任检查自动应答：选择选项 ${bestOption}`, { module: 'restaurant', event: 'restaurant_trust_check', result: 'ok' });
            } catch (error: any) {
                noteError('信任检查应答', error);
            }
        }
    }
    return handled;
}

/** 好友互动：进好友餐厅蹭饭（moochDish）与帮忙清垃圾（cleanTrash）。 */
async function autoFriendInteract(): Promise<number> {
    const friends = await service.getFriendsPlain();
    if (!friends.length) return 0;
    const now = Date.now();
    const usable = friends.filter((friend: any) => {
        const gid = toNum(friend?.gid);
        if (!gid) return false;
        if ((friendInteractBlocked.get(gid) || 0) > now) return false;
        const social = friend?.restaurant?.social;
        return !!social && (!!social.can_mooch || !!social.can_clean_trash);
    });
    if (!usable.length) return 0;
    let touched = 0;
    for (const friend of usable.slice(0, MAX_FRIEND_INTERACT_PER_CYCLE)) {
        const gid = toNum(friend?.gid);
        const social = friend?.restaurant?.social || {};
        try {
            await withFriendRestaurant(gid, 0, async () => {
                let done = false;
                if (social.can_mooch) {
                    try {
                        await execute('moochDish', { hostGid: gid });
                        done = true;
                    } catch (error: any) {
                        const text = String(error?.message || error || '');
                        if (!text.includes('暂未开放') && !text.includes('不能蹭') && !text.includes('没有菜')) noteError('蹭饭', error);
                    }
                }
                if (social.can_clean_trash) {
                    const view = await execute('getVisitorView', { hostGid: gid, hostType: 0 });
                    const trashes = Array.isArray(view?.restaurant?.social?.trashes) ? view.restaurant.social.trashes : [];
                    const trashIds = trashes.map((t: any) => toNum(t?.trash_id)).filter(Boolean);
                    if (trashIds.length) {
                        const cleaned = await execute('cleanTrash', { hostGid: gid, trashIds });
                        if (toNum(cleaned?.cleaned_count) > 0 || trashIds.length) done = true;
                    }
                }
                if (done) {
                    touched++;
                    const label = String(friend?.remark || friend?.name || gid);
                    log('餐厅', `好友互动完成：${label}`, { module: 'restaurant', event: 'restaurant_friend_interact', result: 'ok' });
                }
            });
        } catch (error: any) {
            noteError('好友互动', error);
        }
        friendInteractBlocked.set(gid, now + (touched > 0 ? FRIEND_INTERACT_COOLDOWN_MS : FRIEND_INTERACT_COOLDOWN_MS * 2));
    }
    return touched;
}

/** 自动送花：消耗餐厅仓库里的鲜花道具给指定好友。 */
async function autoSendFlower(): Promise<number> {
    const auto: any = getAutomation();
    const rawTargets = Array.isArray(auto?.restaurant_flower_friend_gids) ? auto.restaurant_flower_friend_gids : [];
    const targets = rawTargets.map((gid: any) => toNum(gid)).filter((gid: number) => gid > 0);
    if (!targets.length) return 0;
    const usable = await service.getUsableItems();
    const flowers = FLOWER_ITEM_IDS
        .map(id => usable.find((item: any) => toNum(item?.itemId) === id && toNum(item?.count) > 0))
        .filter(Boolean) as any[];
    if (!flowers.length) {
        log('餐厅', '餐厅仓库暂无可用鲜花道具，暂停自动送花', { module: 'restaurant', event: 'restaurant_flower', result: 'warn' });
        return 0;
    }
    const today = new Date().toISOString().slice(0, 10);
    let sent = 0;
    for (const hostGid of targets) {
        if (flowerBlockedDate.get(hostGid) === today) continue;
        const flower = flowers.find((item: any) => toNum(item.count) > 0);
        if (!flower) break;
        try {
            await withFriendRestaurant(hostGid, 0, async () => {
                await execute('useItem', { itemId: flower.itemId, uid: flower.uid, count: 1, hostGid });
            });
            flower.count = toNum(flower.count) - 1;
            flowerBlockedDate.set(hostGid, today);
            sent++;
            log('餐厅', `已送花给好友 ${hostGid}`, { module: 'restaurant', event: 'restaurant_flower', result: 'ok' });
        } catch (error: any) {
            flowerBlockedDate.set(hostGid, today);
            const text = String(error?.message || error || '');
            if (!text.includes('上限') && !text.includes('不足')) noteError('送花', error);
        }
    }
    return sent;
}

async function autoStaffClaim(): Promise<number> {
    const reply = await execute('getEmployOverview');
    const active = reply?.employee_state?.active || [];
    const ids = active.filter((row: any) => toNum(row.status) === 2 && toNum(row.employment_id) > 0).map((row: any) => toNum(row.employment_id));
    if (!ids.length) return 0;
    await execute('claimWage', { employmentIds: ids });
    return ids.length;
}

function chooseJob(overview: any): number {
    const staffs = overview?.employer_state?.staffs || [];
    for (const job of [1, 2, 3]) {
        const quota = (overview?.employer_state?.quotas || []).find((row: any) => toNum(row.job) === job);
        const current = staffs.filter((row: any) => toNum(row.job) === job).length;
        if (!quota || current < toNum(quota.max)) return job;
    }
    return 1;
}

function candidateScore(row: any): number {
    const buffs = Array.isArray(row?.buffs) ? row.buffs : [];
    const buffScore = buffs.reduce((sum: number, buff: any) => sum + toNum(buff.effect_value) * Math.max(1, toNum(buff.grade)), 0);
    const shopScore = Math.min(500, toNum(row?.shop?.build_score) / 20);
    return buffScore + shopScore;
}

async function autoHire(): Promise<number> {
    const overview = await execute('getEmployOverview');
    const worker = overview?.employer_state || {};
    const staffs = worker.staffs || [];
    const maxStaffs = toNum(worker.max_staffs);
    const nowSec = getServerTimeSec();
    // 即将/已经到期的店员可由最优候选补位，其余满员时不重复雇佣。
    const expiring = staffs.filter((row: any) => {
        const endAt = toNum(row.end_at);
        return endAt > 0 && endAt <= nowSec + 300;
    }).length;
    if (maxStaffs > 0 && staffs.length - expiring >= maxStaffs) return 0;
    const reply = await execute('getStaffCandidates', {});
    const candidates = Array.isArray(reply?.candidates) ? reply.candidates : [];
    const available = candidates.filter((row: any) =>
        (toNum(row.state) === 1 || toNum(row.state) === 2)
        && toNum(row.target?.gid) > 0 && (row.hire_costs || []).length);
    if (!available.length) return 0;
    const candidate = available.sort((a: any, b: any) => candidateScore(b) - candidateScore(a))[0];
    const target = {
        source: toNum(candidate.target?.source) || 1,
        target_id: toNum(candidate.target.gid),
        tier_id: toNum(candidate.hire_costs[0].tier_id),
        job: chooseJob(overview),
        ark_token: '',
        cfg_id: toNum(candidate.cfg_id),
    };
    await execute('hireStaff', { targets: [target] });
    const buffNames = (candidate.buffs || []).map((b: any) => b.name).filter(Boolean).join('、');
    log('餐厅', `自动雇佣最优店员 ${candidate.target?.name || candidate.target.gid}（${buffNames || '无特殊加成'}）`, {
        module: 'restaurant', event: 'restaurant_hire', result: 'ok', score: candidateScore(candidate),
    });
    return 1;
}

async function autoUseTakeout(): Promise<number> {
    const items = await service.getUsableItems();
    let used = 0;
    for (const usable of items) {
        if (usable.effect !== '餐厅外卖' || toNum(usable.count) <= 0) continue;
        const itemId = toNum(usable.itemId);
        if ((useTakeoutBlocked.get(itemId) || 0) > Date.now()) continue;
        try {
            await execute('useItem', { itemId, uid: toNum(usable.uid), count: toNum(usable.count) });
            useTakeoutBlocked.delete(itemId);
            used++;
        } catch (error) {
            // 参数不被服务端接受时不要每轮空撞，30 分钟后再试。
            useTakeoutBlocked.set(itemId, Date.now() + 30 * 60_000);
            const text = String(error?.message || error || '');
            if (!text.includes('1000020')) noteError('使用外卖道具', error);
        }
    }
    return used;
}

async function getItemBalance(itemId: number): Promise<number> {
    try {
        const bag = await warehouse.getBag();
        return warehouse.getBagItems(bag).filter((item: any) => toNum(item.id) === itemId)
            .reduce((sum: number, item: any) => sum + toNum(item.count), 0);
    } catch { return 0; }
}

async function costsCovered(costs: any[] | undefined): Promise<boolean> {
    const needed = new Map<number, number>();
    for (const row of costs || []) {
        const id = toNum(row?.id);
        const count = toNum(row?.count);
        if (id > 0 && count > 0) needed.set(id, (needed.get(id) || 0) + count);
    }
    for (const [id, count] of needed) {
        if (await getItemBalance(id) < count) return false;
    }
    return true;
}

function conditionMet(cond: string | undefined, level: number, decorLevel: number): boolean {
    const parsed = cfg.parseRestaurantCondition(cond);
    return (!parsed.restaurantLevel || level >= parsed.restaurantLevel)
        && (!parsed.decorLevel || decorLevel >= parsed.decorLevel);
}

function furnitureOf(itemId: any) {
    const id = toNum(itemId);
    const direct = cfg.getRestaurantFurniture(id);
    if (direct) return direct;
    return (cfg.furniture || []).find((row: any) => String(row.default_skins || '').split(';').includes(String(id)));
}

function schemeTablePositions(): Array<{ x: number, y: number, direction: number }> {
    const seen = new Set<string>();
    const out: Array<{ x: number, y: number, direction: number }> = [];
    for (const scheme of cfg.layoutSchemes || []) {
        for (const part of String(scheme.layout || '').split(';')) {
            const [token, x, y, direction] = part.split(':').map(value => Number(value));
            if (token !== 1 || !Number.isFinite(x) || !Number.isFinite(y)) continue;
            const key = `${x}:${y}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ x, y, direction: Number.isFinite(direction) ? direction : 2 });
        }
    }
    return out.sort((a, b) => a.y - b.y || a.x - b.x);
}

async function saveLayoutWithPreview(layoutId: number, name: string, change: any): Promise<any> {
    const preview = await execute('previewSaveLayout', { layoutId, change });
    if (!(await costsCovered(preview?.costs))) throw new Error('保存布局所需货币不足');
    return execute('saveLayout', { layoutId, change: preview?.change || change, name });
}

async function autoPlaceFurniture(restaurant: any, inventoryReply: any): Promise<number> {
    if (Date.now() < placementBlockedUntil) return 0;
    const layout = restaurant?.layout;
    if (!layout?.layout_id) return 0;
    const placed = Array.isArray(layout.furnitures) ? layout.furnitures : [];
    const placedIds = new Set(placed.map((row: any) => toNum(row.instance_id)));
    const inventory = Array.isArray(inventoryReply?.furnitures) ? inventoryReply.furnitures : [];
    const candidate = inventory.find((row: any) => {
        if (!row || placedIds.has(toNum(row.instance_id))) return false;
        const config = furnitureOf(row.item_id);
        return config?.furniture_type === '桌椅' && toNum(row.instance_id) > 0;
    });
    if (!candidate) return 0;
    const occupied = new Set(placed.map((row: any) => `${toNum(row.placement?.position_x)}:${toNum(row.placement?.position_y)}`));
    const existing = placed.find((row: any) => furnitureOf(row.item_id)?.furniture_type === '桌椅')?.placement;
    const zoneId = toNum(existing?.zone_id) || 102;
    const direction = toNum(existing?.direction) || 2;
    const expansion = restaurant?.expansion || {};
    const maxX = Math.max(toNum(expansion.x), ...placed.map((row: any) => toNum(row.placement?.position_x) + 2), 12);
    const maxY = Math.max(toNum(expansion.y), ...placed.map((row: any) => toNum(row.placement?.position_y) + 2), 12);
    const free: Array<{ x: number, y: number }> = [];
    for (let y = 0; y < maxY; y++) {
        for (let x = 0; x < maxX; x++) {
            if (!occupied.has(`${x}:${y}`)) free.push({ x, y });
        }
    }
    // 随机洗牌后在空位中逐个尝试，只新增当前桌椅，不改动任何已有座位。
    for (let i = free.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [free[i], free[j]] = [free[j], free[i]];
    }
    for (const pos of free.slice(0, 12)) {
        const change = {
            added: [{
                instance_id: toNum(candidate.instance_id),
                item_id: toNum(candidate.item_id),
                placement: { zone_id: zoneId, position_x: pos.x, position_y: pos.y, direction },
            }],
        };
        try {
            await saveLayoutWithPreview(toNum(layout.layout_id), String(layout.name || ''), change);
            log('餐厅', `自动摆放桌椅 (${pos.x},${pos.y})`, { module: 'restaurant', event: 'restaurant_build', result: 'ok' });
            return 1;
        } catch (error) {
            if (isBusyError(error)) { noteError('自动摆放', error); return 0; }
        }
    }
    placementBlockedUntil = Date.now() + 10 * 60_000;
    log('餐厅', '自动摆放未找到服务端接受的空位，10 分钟后再试', { module: 'restaurant', event: 'restaurant_build', result: 'none' });
    return 0;
}

async function autoBuyFurniture(restaurant: any, inventoryReply: any): Promise<number> {
    const goods = Array.isArray(inventoryReply?.furniture_goods) ? inventoryReply.furniture_goods : [];
    const level = toNum(restaurant?.profile?.level);
    const decorLevel = toNum(restaurant?.score?.decor_level);
    for (const row of goods) {
        if (!row || !row.unlocked || row.owned) continue;
        const id = toNum(row.id);
        if (!id) continue;
        const config = furnitureOf(row.item_id);
        if (config?.furniture_type !== '桌椅') continue;
        if (toNum(row.limit_count) > 0 && toNum(row.bought_num) >= toNum(row.limit_count)) continue;
        const shop = getShopGoodsById(id);
        if (!shop || !conditionMet(shop.conds, level, decorLevel)) continue;
        const priceId = toNum(shop?.price_id) || 1034;
        const price = toNum(shop?.price_count) || toNum(row.price);
        if (price <= 0) continue;
        const balance = await getItemBalance(priceId);
        if (balance < price) continue;
        try {
            await mall.buyBuildGoods(id, price);
            log('餐厅', `自动购买桌椅 ${row.name || config.furniture_type}`, { module: 'restaurant', event: 'restaurant_build', result: 'ok', goodsId: id });
            return 1;
        } catch (error) { noteError('购买家具', error); return 0; }
    }
    return 0;
}


async function autoApplyBestSkins(restaurant: any, inventoryReply: any): Promise<number> {
    const layout = restaurant?.layout;
    if (!layout?.layout_id) return 0;
    const level = toNum(restaurant?.profile?.level);
    const decorLevel = toNum(restaurant?.score?.decor_level);
    const unlocked = new Set((inventoryReply?.skin_ids || []).map((id: any) => toNum(id)).filter(Boolean));
    for (const item of (layout.furnitures || [])) {
        const config = furnitureOf(item.item_id);
        if (!config || !item.placement) continue;
        const skins = cfg.getRestaurantFurnitureSkins(config.id)
            .filter((row: any) => !row.isDisabled && toNum(row.score) >= 0)
            .sort((a: any, b: any) => toNum(b.score) - toNum(a.score));
        const currentId = toNum(item.skin?.skin_id);
        const currentScore = toNum(skins.find((row: any) => toNum(row.id) === currentId)?.score);
        for (const skin of skins) {
            if (toNum(skin.score) <= currentScore) continue;
            if ((skinBlocked.get(toNum(skin.id)) || 0) > Date.now()) continue;
            const isUnlocked = unlocked.has(toNum(skin.id));
            let goods: any = null;
            if (!isUnlocked) {
                goods = getShopGoodsByItemId(toNum(skin.id), 10);
                if (!goods || !conditionMet(goods.conds, level, decorLevel)) continue;
                const priceId = toNum(goods.price_id) || 1034;
                const price = toNum(goods.price_count);
                if (price > 0 && (await getItemBalance(priceId)) < price) continue;
            }
            const entry = {
                instance_id: toNum(item.instance_id), item_id: toNum(item.item_id), placement: item.placement,
                skin: { skin_id: toNum(skin.id) },
            };
            const change = { updated: [entry] };
            try {
                const preview = await execute('previewSaveLayout', { layoutId: toNum(layout.layout_id), change });
                if (!(await costsCovered(preview?.costs))) continue;
                await execute('saveLayout', {
                    layoutId: toNum(layout.layout_id), change: preview?.change || change, name: String(layout.name || ''),
                });
                log('餐厅', `${isUnlocked ? '应用' : '解锁并应用'}最高装扮分皮肤 ${toNum(skin.id)}（装扮分 ${toNum(skin.score)}）`, {
                    module: 'restaurant', event: 'restaurant_build', result: 'ok', skinId: toNum(skin.id), unlocked: isUnlocked,
                });
                return 1;
            } catch (error: any) {
                if (isBusyError(error)) { noteError('自动换肤', error); return 0; }
                const text = String(error?.message || error || '');
                if (!isUnlocked && goods && /1004003|未解锁/.test(text)) {
                    try {
                        const priceId = toNum(goods.price_id) || 1034;
                        const price = toNum(goods.price_count);
                        if (price <= 0 || (await getItemBalance(priceId)) >= price) {
                            await mall.buyBuildGoods(toNum(goods.id), price);
                            const preview = await execute('previewSaveLayout', { layoutId: toNum(layout.layout_id), change });
                            if (await costsCovered(preview?.costs)) {
                                await execute('saveLayout', {
                                    layoutId: toNum(layout.layout_id), change: preview?.change || change, name: String(layout.name || ''),
                                });
                                log('餐厅', `购买并应用最高装扮分皮肤 ${toNum(skin.id)}（装扮分 ${toNum(skin.score)}）`, {
                                    module: 'restaurant', event: 'restaurant_build', result: 'ok', skinId: toNum(skin.id), unlocked: false,
                                });
                                return 1;
                            }
                        }
                    } catch (fallbackError: any) {
                        if (isBusyError(fallbackError)) { noteError('自动换肤', fallbackError); return 0; }
                        error = fallbackError;
                    }
                }
                skinBlocked.set(toNum(skin.id), Date.now() + 30 * 60_000);
                noteError('自动换肤', error);
            }
        }
    }
    return 0;
}

async function autoBuild(restaurant: any, wallet: { balance: number }): Promise<number> {
    const level = toNum(restaurant?.profile?.level);
    const decorLevel = toNum(restaurant?.score?.decor_level);
    const expansion = restaurant?.expansion || {};
    const nextExpansion = cfg.getRestaurantExpansion(toNum(expansion.count) + 1);
    if (nextExpansion && conditionMet(nextExpansion.conds, level, decorLevel)) {
        const cost = cfg.parseRestaurantCosts(nextExpansion.items).find((row: any) => row.id === 1034)?.count || 0;
        if (cost <= wallet.balance) {
            const size = Math.max(1, toNum(nextExpansion.size) || 1);
            for (const cells of [{ xCells: size, yCells: 0 }, { xCells: 0, yCells: size }]) {
                try {
                    await execute('expandLayout', cells);
                    wallet.balance -= cost;
                    restaurant.expansion = { ...(restaurant.expansion || {}), count: toNum(expansion.count) + 1 };
                    log('餐厅', `自动扩建餐厅 ×${size}`, { module: 'restaurant', event: 'restaurant_build', result: 'ok' });
                    return 1;
                } catch (error) { if (isBusyError(error)) { noteError('自动扩建', error); return 0; } }
            }
        }
    }
    const furnitures = Array.isArray(restaurant?.layout?.furnitures) ? restaurant.layout.furnitures : [];
    for (const item of furnitures) {
        const config = furnitureOf(item.item_id);
        if (!config) continue;
        const currentLevel = toNum(item.level) || 1;
        const nextLevel = currentLevel + 1;
        if (!cfg.getRestaurantFurnitureLevel(config.furniture_type, nextLevel)) continue;
        const sameType = furnitures.filter((other: any) => furnitureOf(other.item_id)?.furniture_type === config.furniture_type);
        const upgraded = sameType.filter((other: any) => toNum(other.level) >= nextLevel).length;
        const needs = cfg.getRestaurantFurnitureUpgradeNeeds(config.furniture_type, nextLevel);
        const need = needs.find((row: any) => toNum(row.count) === upgraded + 1) || needs[upgraded] || needs[0];
        if (!need || !conditionMet(need.cond, level, decorLevel)) continue;
        const cost = cfg.parseRestaurantCosts(need.items_need).find((row: any) => row.id === 1034)?.count || 0;
        if (cost > wallet.balance) continue;
        try {
            const reply: any = await execute('upgradeFurniture', { instanceId: toNum(item.instance_id) });
            wallet.balance -= cost;
            item.level = toNum(reply?.furniture?.level) || nextLevel;
            log('餐厅', `自动升级家具 ${config.furniture_type} Lv.${currentLevel}→${nextLevel}`, { module: 'restaurant', event: 'restaurant_build', result: 'ok' });
            return 1;
        } catch (error) { if (isBusyError(error)) { noteError('自动升级家具', error); return 0; } }
    }
    return 0;
}

async function claimGrowthFunds(): Promise<number> {
    const reply = await rpcActivity('List', 'ActivityListRequest', 'ActivityListReply', { game_scene_id: 3 });
    const groups = service.flattenActivityGroups(reply?.activities || []);
    let total = 0;
    for (const group of groups) {
        const fund = group?.growth_fund;
        const id = toNum(group?.activity?.activity_id);
        if (!fund || !id) continue;
        for (const tier of fund.tiers || []) {
            const state = toNum(tier?.state);
            if (!(tier?.claimable === true || state === 2)) continue;
            try {
                await rpcActivity('Operate', 'OperateRequest', 'OperateReply', {
                    id, cmd: 76, growth_fund_claim: { tier_id: toNum(tier.tier_id) },
                });
                total++;
            } catch (error) { noteError('成长基金领奖', error); }
        }
    }
    return total;
}

async function claimInviteGifts(): Promise<number> {
    const reply = await rpcActivity('List', 'ActivityListRequest', 'ActivityListReply', { game_scene_id: 3 });
    const groups = service.flattenActivityGroups(reply?.activities || []);
    let total = 0;
    for (const group of groups) {
        const gift = group?.invite_gift;
        const id = toNum(group?.activity?.activity_id);
        if (!gift || !id) continue;
        const tierIds = (gift.tiers || []).filter((tier: any) => toNum(tier?.status) === 1).map((tier: any) => toNum(tier.tier_id)).filter(Boolean);
        if (!tierIds.length) continue;
        try {
            await rpcActivity('Operate', 'OperateRequest', 'OperateReply', { id, cmd: 110, invite_gift_claim_all: { tier_ids: tierIds } });
            total += tierIds.length;
        } catch (error) { noteError('餐厅相聚领奖', error); }
    }
    return total;
}

async function claimEventsManual(): Promise<number> {
    return inScene(() => claimEvents());
}

async function claimEvents(): Promise<number> {
    let total = 0;
    const attempted = new Set<string>();
    for (let pass = 0; pass < 5; pass++) {
        const events = await service.getActivityTaskEvents();
        let claimed = 0;
        for (const event of events) {
            if (!event?.id) continue;
            for (const task of event.tasks || []) {
                // 1.19.0.8 餐厅任务活动：1 进行中 / 2 可领取 / 3 已领取 / 4 未解锁
                if (toNum(task.status) !== 2) continue;
                const key = `${event.id}:task:${task.taskId}`;
                if (attempted.has(key)) continue;
                attempted.add(key);
                try {
                    await executeActivity('Operate', { id: event.id, cmd: 82, task_claim: { task_id: task.taskId } });
                    total++; claimed++;
                } catch (error) { noteError('活动任务领奖', error); }
            }
            for (const tier of event.tiers || []) {
                if (toNum(tier.status) !== 2) continue;
                const key = `${event.id}:tier:${tier.tierId}`;
                if (attempted.has(key)) continue;
                attempted.add(key);
                try {
                    await executeActivity('Operate', { id: event.id, cmd: 83, task_tier_claim: { tier_id: tier.tierId } });
                    total++; claimed++;
                } catch (error) { noteError('活动档位领奖', error); }
            }
        }
        if (!claimed) break;
        await new Promise(resolve => setTimeout(resolve, 300));
    }
    try { total += await claimGrowthFunds(); } catch (error) { noteError('成长基金领奖', error); }
    try { total += await claimInviteGifts(); } catch (error) { noteError('餐厅相聚领奖', error); }
    return total;
}

async function run(): Promise<void> {
    if (getRoutineState().doneToday) return;
    if (Date.now() < busyUntil) { nextCheckAt = busyUntil; return; }
    const auto: any = getAutomation();
    const seconds = getCheckIntervalMs();
    nextCheckAt = Date.now() + seconds * 1000;
    lastRunAt = Date.now();
    const startedAt = Date.now();
    const quiet = isQuietNow();
    try {
        await inScene(async (sceneRestaurant) => {
            let restaurant = sceneRestaurant || await execute('getRestaurant').then((reply: any) => reply?.restaurant || null);
            if (!restaurant) return;
            restaurantLevel = toNum(restaurant?.profile?.level);
            restaurantDecorLevel = toNum(restaurant?.score?.decor_level);
            const actions: string[] = [];
            if (enabled('restaurant_auto_orders')) {
                try { const n = await autoOrders(restaurant); if (n) actions.push(`上菜/结账${n}`); } catch (error) { noteError('上菜', error); }
                if (enabled('restaurant_auto_simulate_orders') && Date.now() >= busyUntil) {
                    try { const n = await autoSimulateOrders(restaurant); if (n) actions.push(`迎客下单${n}`); } catch (error) { noteError('模拟下单', error); }
                }
            }
            if (enabled('restaurant_auto_restock')) {
                try { const n = await autoRestock(restaurant, Number(auto?.restaurant_restock_threshold_percent) || 20); if (n) actions.push(`补货${n}`); } catch (error) { noteError('补货', error); }
            }
            if (enabled('restaurant_auto_trial')) {
                try { const n = await autoTrial(); if (n) actions.push(`试配解锁:${n}`); } catch (error) { noteError('试配', error); }
            }
            if (enabled('restaurant_auto_research')) {
                try { const n = await autoResearch(); if (n) actions.push(`研发${n}`); } catch (error) { noteError('研发', error); }
            }
            if (enabled('restaurant_auto_speed_research')) {
                try { const n = await autoSpeedResearch(); if (n) actions.push(`加速研发${n}`); } catch (error) { noteError('研发加速', error); }
            }
            if (enabled('restaurant_auto_study') && !quiet) {
                try { const n = await autoStudy(); if (n) actions.push(`偷师${n}`); } catch (error) { noteError('偷师', error); }
            }
            if (enabled('restaurant_auto_clean_social')) {
                try { const n = await autoCleanSocial(restaurant); if (n) actions.push(`清理社交${n}`); } catch (error) { noteError('清理社交', error); }
            }
            if (enabled('restaurant_auto_trust_check')) {
                try { const n = await autoTrustCheck(); if (n) actions.push(`信任应答${n}`); } catch (error) { noteError('信任检查应答', error); }
            }
            if (enabled('restaurant_auto_friend_interact') && !quiet) {
                try { const n = await autoFriendInteract(); if (n) actions.push(`好友互动${n}`); } catch (error) { noteError('好友互动', error); }
            }
            if (enabled('restaurant_auto_send_flower') && !quiet) {
                try { const n = await autoSendFlower(); if (n) actions.push(`送花${n}`); } catch (error) { noteError('送花', error); }
            }
            if (enabled('restaurant_auto_staff_claim')) {
                try { const n = await autoStaffClaim(); if (n) actions.push(`领工资${n}`); } catch (error) { noteError('员工工资', error); }
            }
            if (enabled('restaurant_auto_hire')) {
                try { const n = await autoHire(); if (n) actions.push(`雇佣${n}`); } catch (error) { noteError('雇佣', error); }
            }
            if (enabled('restaurant_auto_use_takeout')) {
                try { const n = await autoUseTakeout(); if (n) actions.push(`使用外卖${n}`); } catch (error) { noteError('使用外卖', error); }
            }
            if (enabled('restaurant_event_claim')) {
                try { const n = await claimEvents(); if (n) actions.push(`活动领奖${n}`); } catch (error) { noteError('活动领奖', error); }
            }
            if (enabled('restaurant_auto_tasks')) {
                try { const n = await tasks.claimAll(); if (n) actions.push(`任务领奖${n}`); } catch (error) { noteError('任务领奖', error); }
            }
            if (enabled('restaurant_auto_daily_gift')) {
                try { const n = await mall.claimDailyGift(); if (n) actions.push(`每日礼包${n}`); } catch (error) { noteError('每日礼包', error); }
            }
            if (enabled('restaurant_auto_share')) {
                try { const n = await mall.claimRestaurantShareGift(); if (n) actions.push(`分享礼包${n}`); } catch (error) { noteError('分享礼包', error); }
            }
            if (enabled('restaurant_auto_build') && Date.now() >= busyUntil) {
                try {
                    let buildCount = 0;
                    let inventoryReply: any = null;
                    try { inventoryReply = await execute('getBuildInventory'); } catch (error) { noteError('读取建筑库存', error); }
                    if (inventoryReply) {
                        if (enabled('restaurant_auto_skin')) {
                            buildCount += await autoApplyBestSkins(restaurant, inventoryReply);
                        }
                        buildCount += await autoPlaceFurniture(restaurant, inventoryReply);
                        if (!buildCount && Date.now() >= placementBlockedUntil) {
                            const bought = await autoBuyFurniture(restaurant, inventoryReply);
                            if (bought) {
                                buildCount += bought;
                                try {
                                    inventoryReply = await execute('getBuildInventory');
                                    buildCount += await autoPlaceFurniture(restaurant, inventoryReply);
                                } catch (error) { noteError('读取建筑库存', error); }
                            }
                        }
                    }
                    const wallet = { balance: await getItemBalance(1034) };
                    for (let round = 0; round < 6 && Date.now() >= busyUntil; round++) {
                        const moved = await autoBuild(restaurant, wallet);
                        if (!moved) break;
                        buildCount += moved;
                        await sleep(200);
                    }
                    if (buildCount) actions.push(`装修推进${buildCount}`);
                } catch (error) { noteError('自动装修', error); }
            }
            if (enabled('restaurant_auto_orders') && Date.now() >= busyUntil) {
                for (let round = 0; round < 3 && Date.now() >= busyUntil; round++) {
                    await sleep(1500);
                    try {
                        const latest = await execute('getRestaurant').then((reply: any) => reply?.restaurant || null);
                        if (!latest) break;
                        const n = await autoOrders(latest);
                        if (n) actions.push(`上菜/结账${n}`);
                    } catch (error) { noteError('上菜', error); }
                }
            }
            const elapsedMs = Date.now() - startedAt;
            if (actions.length) {
                log('餐厅', `自动处理：${actions.join('，')}（耗时 ${(elapsedMs / 1000).toFixed(1)}s）`, {
                    module: 'restaurant', event: 'restaurant_auto', result: 'ok', elapsedMs, actionCount: actions.length,
                });
            } else if (startedAt - lastCycleLogAt >= 15_000) {
                lastCycleLogAt = startedAt;
                const pendingOrders = (Array.isArray(restaurant?.open_orders) ? restaurant.open_orders : []).length;
                log('餐厅', `自动巡查完成：暂无可执行动作（在途订单 ${pendingOrders}，耗时 ${(elapsedMs / 1000).toFixed(1)}s）`, {
                    module: 'restaurant', event: 'restaurant_auto', result: 'none', elapsedMs, pendingOrders,
                });
            }
        });
    } catch (error: any) {
        noteError('自动巡查', error);
    } finally {
        lastFinishAt = Date.now();
    }
}

function resetSchedule(): void {
    nextCheckAt = 0;
}

module.exports = { getRoutineState, nextRunAt, resetSchedule, run, claimEvents, claimEventsManual, SWITCH_KEYS };
