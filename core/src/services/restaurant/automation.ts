export {};

const { getAutomation } = require('../../models/store');
const { getServerTimeSec, toNum, log, sleep } = require('../../utils/utils');
const { inScene, rpcActivity } = require('./transport');
const { execute, executeActivity } = require('./actions');
const service = require('./service');
const warehouse = require('../warehouse');
const cfg = require('../../config/restaurantConfig');
const { getShopGoodsById, getShopGoodsByItemId } = require('../../config/gameConfig');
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
const studyBlocked = new Map<number, number>();
let studyBlockedNoticeAt = 0;
const skinBlocked = new Map<number, number>();
const blockedTrial = new Map<number, number>();
const trialTried = new Map<number, Set<string>>();
const TRIAL_ATTEMPTS_PER_RUN = 40;
const TRIAL_MAX_COMBOS = 600;
// 研发会一次性吃掉大量美食金币（炝黄瓜 40600、凉拌折耳根 21700…），
// 余额要留给补货/装修/雇佣，所以研发只在「扣掉后仍有余量」时才发起。
const RESEARCH_COIN_RESERVE = 5000;
let restaurantLevel = 0;
let restaurantDecorLevel = 0;

const SWITCH_KEYS = [
    'restaurant_auto_orders', 'restaurant_auto_simulate_orders', 'restaurant_auto_restock', 'restaurant_auto_research',
    'restaurant_auto_trial', 'restaurant_auto_study', 'restaurant_auto_staff_claim', 'restaurant_auto_hire',
    'restaurant_auto_use_takeout', 'restaurant_event_claim', 'restaurant_auto_tasks', 'restaurant_auto_daily_gift', 'restaurant_auto_build', 'restaurant_auto_skin', 'restaurant_auto_share',
];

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
// 策略：① 已可揭示提示（can_reveal）→ revealRecipe 拿线索食材直接试配；② 候选池组合数
// 不大的菜穷举试配（服务端只反馈对错，不消耗资源）；命中后立即研发。
// 已试过的组合跨轮记录，避免重复浪费尝试次数。
function trialComboKey(ids: number[]): string {
    return [...ids].sort((a: number, b: number) => a - b).join(',');
}

function enumerateCombos(pool: number[], need: number): number[][] {
    const out: number[][] = [];
    const pick: number[] = [];
    const walk = (start: number) => {
        if (out.length > TRIAL_MAX_COMBOS) return;
        if (pick.length === need) { out.push([...pick]); return; }
        for (let i = start; i < pool.length; i++) {
            pick.push(pool[i]);
            walk(i + 1);
            pick.pop();
        }
    };
    walk(0);
    return out;
}

async function autoTrial(): Promise<string> {
    const overview = await service.getRecipeRaw();
    const progressMap = new Map<number, any>();
    for (const p of service.recipeList(overview)) progressMap.set(toNum(p.dish_id), p);
    let attempts = 0;
    // 只处理服务端下发了菜谱条目的菜：服务端只下发「已解锁」的菜（其余 450 道本地配置
    // 里 state=0，不在 progress 中），遍历全表会对着不存在的菜反复试配，刷 1054204/1054206。
    // 之后再按配置的解锁条件（餐厅等级/装修等级）二次过滤，只试配当前等级真正可研发的菜。
    const candidates = service.recipeList(overview).filter((progress: any) => {
        const dishId = toNum(progress?.dish_id);
        const state = toNum(progress?.recipe_state);
        if (!dishId || state === 2 || state === 4) return false;
        const dish = cfg.getRestaurantDish(dishId);
        if (!dish) return false;
        const cond = cfg.parseRestaurantCondition(dish.cond);
        if (cond.restaurantLevel && restaurantLevel < cond.restaurantLevel) return false;
        if (cond.decorLevel && restaurantDecorLevel < cond.decorLevel) return false;
        return true;
    });
    for (const progress of candidates) {
        const dishId = toNum(progress?.dish_id);
        const dishRow = cfg.getRestaurantDish(dishId);
        const dish = service.decorateDish(dishRow, progress);
        const need = toNum(dish.ingredientCount);
        const pool: number[] = (dish.candidateIngredients || []).map((x: any) => toNum(x)).filter(Boolean);
        if (need <= 0 || pool.length <= need) continue;
        const dishName = String(dish.name || dishId);
        let matched: number[] | null = null;
        // ① 失败次数已够，可直接揭示配方提示（服务端线索食材）。
        if (progress?.trial_progress?.can_reveal) {
            try {
                const reply = await execute('revealRecipe', { dishId });
                const ids = (reply?.ingredient_ids || []).map((x: any) => toNum(x)).filter(Boolean);
                if (ids.length >= need) {
                    const r = await execute('trialRecipe', { dishId, ingredient_ids: ids.slice(0, need) });
                    if (r?.matched) matched = ids.slice(0, need);
                }
            } catch (error) { blockedTrial.set(dishId, Date.now() + 30 * 60_000); noteError(`试配揭示(${dishName})`, error); continue; }
        }
        // ② 小候选池穷举（跳过已试组合）。
        if (!matched) {
            const tried = trialTried.get(dishId) || new Set<string>();
            trialTried.set(dishId, tried);
            const combos = enumerateCombos(pool, need);
            if (combos.length > TRIAL_MAX_COMBOS) continue;
            for (const combo of combos) {
                if (attempts >= TRIAL_ATTEMPTS_PER_RUN) break;
                const key = trialComboKey(combo);
                if (tried.has(key)) continue;
                tried.add(key);
                attempts++;
                try {
                    const r = await execute('trialRecipe', { dishId, ingredient_ids: combo });
                    if (r?.matched) { matched = combo; break; }
                } catch (error) {
                    blockedTrial.set(dishId, Date.now() + 30 * 60_000);
                    noteError(`试配(${dishName})`, error);
                    break;
                }
                await sleep(300);
            }
        }
        if (!matched) continue;
        // 命中配方立即研发；研发失败只屏蔽研发，不影响已解锁的配方。
        log('餐厅', `试配命中 ${dishName}（${matched.join('+')}），开始研发`, { module: 'restaurant', event: 'restaurant_trial', result: 'ok' });
        // 研发要花美食金币：余额不足时只保留已解锁的配方，等金币够了由 autoResearch 接手。
        const researchCost = cfg.parseRestaurantCosts(cfg.getRestaurantDish(dishId)?.research_cost)
            .find((entry: any) => entry.id === 1034)?.count || 0;
        const coinBalance = await getItemBalance(1034);
        if (researchCost > coinBalance - RESEARCH_COIN_RESERVE) {
            log('餐厅', `${dishName} 配方已解锁，但美食金币不足（需 ${researchCost}，余 ${coinBalance}），暂缓研发`, {
                module: 'restaurant', event: 'restaurant_research', result: 'warn',
            });
            return dishName;
        }
        try {
            await execute('researchRecipe', { dishId });
            return dishName;
        } catch (error) {
            blockedResearch.set(dishId, Date.now() + 30 * 60_000);
            noteError(`研发(${dishName})`, error);
            return dishName;
        }
    }
    return '';
}

async function autoStudy(): Promise<string> {
    const dispatchReply = await execute('getStudyDispatches');
    const records = Array.isArray(dispatchReply?.records) ? dispatchReply.records : [];
    if (records.some((row: any) => toNum(row.state) === 1)) return '';
    const done = records.find((row: any) => toNum(row.state) === 2);
    if (done) {
        try { await execute('payStudyTuition', { dispatchId: done.dispatch_id }); } catch {}
        try { await execute('recallStudy', { dispatchId: done.dispatch_id }); } catch {}
        return '完成偷师';
    }
    if (records.some((row: any) => toNum(row.state) === 2)) return '';
    const friends = await service.getFriendsPlain();
    for (const friend of friends) {
        if (!friend?.restaurant?.study?.can_study) continue;
        const hostGid = toNum(friend.gid);
        if (!hostGid) continue;
        if ((studyBlocked.get(hostGid) || 0) > Date.now()) continue;
        try {
            const reply = await execute('getStudyCandidates', { hostGid, hostType: 0 });
            const candidates = Array.isArray(reply?.candidates) ? reply.candidates : [];
            const candidate = candidates
                .filter((row: any) => toNum(row.dish_id) > 0 && toNum(row.total_proficiency) < toNum(row.proficiency_cap))
                .sort((a: any, b: any) => (toNum(b.proficiency_cap) - toNum(b.total_proficiency))
                    - (toNum(a.proficiency_cap) - toNum(a.total_proficiency)))[0];
            if (!candidate) continue;
            await execute('dispatchStudy', { hostGid, dishId: toNum(candidate.dish_id), hostType: 0 });
            const dish = cfg.getRestaurantDish(toNum(candidate.dish_id));
            log('餐厅', `开始偷师 ${dish?.name || candidate.dish_id}（${friend.name || hostGid}）`, { module: 'restaurant', event: 'restaurant_study', result: 'ok' });
            return dish?.name || String(candidate.dish_id);
        } catch (error: any) {
            const message = String(error?.message || error || '');
            if (message.includes('1054102') || message.includes('非双向好友') || message.includes('已拉黑')) {
                studyBlocked.set(hostGid, Date.now() + 6 * 60 * 60_000);
                continue;
            }
            // 1054114：需先进入对方餐厅场景才能读取可偷师菜品；协议端暂不模拟进店，限频避免每轮刷屏。
            if (message.includes('1054114') || message.includes('不在对方餐厅内')) {
                studyBlocked.set(hostGid, Date.now() + 30 * 60_000);
                if (Date.now() - studyBlockedNoticeAt > 10 * 60_000) {
                    studyBlockedNoticeAt = Date.now();
                    log('餐厅', '自动偷师需先进入好友餐厅场景，暂跳过（好友页仍显示可偷师好友）', {
                        module: 'restaurant', event: 'restaurant_study', result: 'none',
                    });
                }
                continue;
            }
            noteError('偷师', error);
        }
    }
    return '';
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
        try {
            await execute('useItem', { itemId: usable.itemId, count: toNum(usable.count) });
            used++;
        } catch (error) { noteError('使用外卖道具', error); }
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
    const seconds = Math.max(5, Math.min(300, Number(auto?.restaurant_check_seconds) || 10));
    nextCheckAt = Date.now() + seconds * 1000;
    lastRunAt = Date.now();
    const startedAt = Date.now();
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
            if (enabled('restaurant_auto_study')) {
                try { const n = await autoStudy(); if (n) actions.push(`偷师${n}`); } catch (error) { noteError('偷师', error); }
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
