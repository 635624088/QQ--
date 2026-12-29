import type { RstDish, RstExpansion, RstFurniture, RstFurnitureLevelNeed } from '../types/restaurant';
import dishRows from '../gameConfig/rstconfig/RSTRestaurantDish.json';
import cuisineRows from '../gameConfig/rstconfig/RSTRestaurantCuisine.json';
import levelRows from '../gameConfig/rstconfig/RSTRestaurantLevel.json';
import furnitureRows from '../gameConfig/rstconfig/RSTRestaurantFurniture.json';
import furnitureSkinRows from '../gameConfig/rstconfig/RSTRestaurantFurnitureSkin.json';
import furnitureLevelRows from '../gameConfig/rstconfig/RSTRestaurantFurnitureLevel.json';
import furnitureLevelNeedRows from '../gameConfig/rstconfig/RSTRestaurantFurnitureLevelNeed.json';
import expansionRows from '../gameConfig/rstconfig/RSTRestaurantExpansion.json';
import layoutSchemeRows from '../gameConfig/rstconfig/RSTRestaurantLayoutScheme.json';
import layoutSlotRows from '../gameConfig/rstconfig/RSTRestaurantLayoutSchemeSlot.json';
import staffTierRows from '../gameConfig/rstconfig/RSTRestaurantStaffTier.json';
import roleRows from '../gameConfig/rstconfig/RSTRestaurantPlayerRole.json';
import buffRows from '../gameConfig/rstconfig/RSTRestaurantBuff.json';
import ingredientRows from '../gameConfig/rstconfig/RSTRestaurantIngredient.json';
import waiterRows from '../gameConfig/rstconfig/RSTRestaurantWaiter.json';
import cookRows from '../gameConfig/rstconfig/RSTRestaurantCook.json';
import guardRows from '../gameConfig/rstconfig/RSTRestaurantGuard.json';
import dishSlotRows from '../gameConfig/rstconfig/RSTRestaurantDishSlot.json';
import itemUseRows from '../gameConfig/ItemUseConfig.json';

const dishes = dishRows as unknown as RstDish[];
const cuisines = cuisineRows as unknown as Array<{ cuisine_id: number, name: string, initial_recipe_id: number, signature_recipe_ids: string, description: string, recommend_names: string }>;
const levels = levelRows as unknown as Array<{ level: number, exp: number, employee_limit: number, base_wage_per_hour: number, equal_dining_time_ms?: number }>;
const furniture = furnitureRows as unknown as RstFurniture[];
const furnitureSkins = furnitureSkinRows as unknown as Array<{ id: number, furniture_id: number, isDisabled?: boolean, score?: number }>;
const furnitureLevels = furnitureLevelRows as unknown as Array<{ furniture_type: string, level: number, score_gain: number, buff_ids?: string }>;
const furnitureLevelNeeds = furnitureLevelNeedRows as unknown as RstFurnitureLevelNeed[];
const expansions = expansionRows as unknown as RstExpansion[];
const layoutSchemes = layoutSchemeRows as unknown as Array<{ id: number, name: string, preview: string | null, mapId: number, slot: number, layout: string }>;
const layoutSlots = layoutSlotRows as unknown as Array<{ slot_id: number, cond?: string, buy_costs?: string }>;
const staffTiers = staffTierRows as unknown as Array<{ id: number, hire_sec: number, name: string }>;
const roles = roleRows as unknown as Array<{ ID: number, is_default: number, name: string }>;
const buffs = buffRows as unknown as Array<{ id: number, name: string, attr_type: string, op_type: string, value: number, desc: string }>;
const ingredients = ingredientRows as unknown as Array<{ ingredient_id: number, type: number, name: string }>;
const waiters = waiterRows as unknown as Array<{ id: number, name: string, staff_type: string, desc: string }>;
const cooks = cookRows as unknown as Array<{ id: number, name: string, staff_type: string, desc: string }>;
const guards = guardRows as unknown as Array<{ id: number, name: string, staff_type: string, desc: string, value: number }>;
const restaurantItemUses = itemUseRows as unknown as Array<{ id: number, item_id: number, scene?: string, effect?: string }>;
const dishSlots = dishSlotRows as unknown as Array<{ slot_id: number, slot_type: string, restaurant_level: number, capacity: number }>;

const dishMap = new Map(dishes.map(row => [Number(row.dish_id), row]));
const cuisineMap = new Map(cuisines.map(row => [Number(row.cuisine_id), row]));
const furnitureMap = new Map(furniture.map(row => [Number(row.id), row]));
const expansionMap = new Map(expansions.map(row => [Number(row.times), row]));
const schemeMap = new Map(layoutSchemes.map(row => [Number(row.id), row]));
const slotMap = new Map(layoutSlots.map(row => [Number(row.slot_id), row]));

export function getRestaurantDish(id: number): RstDish | undefined { return dishMap.get(Number(id)); }
export function getRestaurantCuisine(id: number) { return cuisineMap.get(Number(id)); }
export function getRestaurantLevelInfo(level: number) { return levels.find(row => Number(row.level) === Number(level)); }
export function getRestaurantFurniture(id: number): RstFurniture | undefined { return furnitureMap.get(Number(id)); }
export function getRestaurantExpansion(times: number) { return expansionMap.get(Number(times)); }
export function getRestaurantLayoutScheme(id: number) { return schemeMap.get(Number(id)); }
export function getRestaurantLayoutSlot(id: number) { return slotMap.get(Number(id)); }
export function getRestaurantStaffTier(id: number) { return staffTiers.find(row => Number(row.id) === Number(id)); }
export function getRestaurantRole(id: number) { return roles.find(row => Number(row.ID) === Number(id)); }
export function getRestaurantBuff(id: number) { return buffs.find(row => Number(row.id) === Number(id)); }
export function getRestaurantIngredient(id: number) { return ingredients.find(row => Number(row.ingredient_id) === Number(id)); }
export function getRestaurantCook(id: number) { return cooks.find(row => Number(row.id) === Number(id)); }
export function getRestaurantWaiter(id: number) { return waiters.find(row => Number(row.id) === Number(id)); }
export function getRestaurantGuard(id: number) { return guards.find(row => Number(row.id) === Number(id)); }
export function getRestaurantDishSlotRows() { return dishSlots; }
export function getRestaurantItemUseConfigs() { return restaurantItemUses; }
export function getRestaurantDishSlotCapacity(type: string, level: number): number {
    return dishSlots.find(row => row.slot_type === type && Number(row.restaurant_level) === Number(level))?.capacity || 0;
}
export function getRestaurantFurnitureSkins(furnitureId: number) {
    return furnitureSkins.filter(row => Number(row.furniture_id) === Number(furnitureId) && !row.isDisabled);
}
export function getRestaurantFurnitureLevel(type: string, level: number) {
    return furnitureLevels.find(row => row.furniture_type === type && Number(row.level) === Number(level));
}
export function getRestaurantFurnitureUpgradeNeeds(type: string, level: number): RstFurnitureLevelNeed[] {
    return furnitureLevelNeeds.filter(row => row.furniture_type === type && Number(row.level) === Number(level));
}
export function getRestaurantFurnitureTypes(): string[] {
    return [...new Set(furniture.map(row => row.furniture_type))];
}
export function getRestaurantCookAndWaiterNames(id: number): string {
    return getRestaurantCook(id)?.name || getRestaurantWaiter(id)?.name || getRestaurantGuard(id)?.name || `员工 #${id}`;
}
export function parseRestaurantCosts(text: string | null | undefined): Array<{ id: number, count: number }> {
    if (!text) return [];
    return String(text).split(';').map(part => part.split(':')).map(([id, count]) => ({ id: Number(id), count: Number(count) }))
        .filter(row => Number.isFinite(row.id) && row.id > 0 && Number.isFinite(row.count) && row.count > 0);
}
export function parseRestaurantCondition(text: string | null | undefined): { restaurantLevel: number, decorLevel: number } {
    const value = String(text || '');
    const level = Number(value.match(/餐厅等级:(\d+)/)?.[1] || 0);
    const decor = Number(value.match(/餐厅装修等级:(\d+)/)?.[1] || 0);
    return { restaurantLevel: level, decorLevel: decor };
}

export { dishes, cuisines, levels, furniture, furnitureLevels, furnitureLevelNeeds, expansions, layoutSchemes, staffTiers, roles, buffs, ingredients };
