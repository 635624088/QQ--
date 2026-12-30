import type { RestaurantAutomationConfig } from '../types/config';
export {};

export const RESTAURANT_AUTOMATION_DEFAULTS: RestaurantAutomationConfig = {
    restaurant_auto_orders: true,
    restaurant_auto_simulate_orders: true,
    restaurant_auto_restock: true,
    restaurant_auto_research: true,
    restaurant_auto_trial: true,
    restaurant_auto_study: true,
    restaurant_auto_staff_claim: true,
    restaurant_auto_hire: true,
    restaurant_auto_use_takeout: true,
    restaurant_event_claim: true,
    restaurant_auto_tasks: true,
    restaurant_auto_daily_gift: true,
    restaurant_auto_build: true,
    restaurant_auto_skin: true,
    restaurant_auto_share: true,
    restaurant_check_seconds: 20,
    restaurant_restock_threshold_percent: 30,
};

export const RESTAURANT_AUTOMATION_NUMERIC_RANGES: Record<string, { min: number, max: number, fallback: number }> = {
    restaurant_check_seconds: { min: 5, max: 300, fallback: 20 },
    restaurant_restock_threshold_percent: { min: 1, max: 100, fallback: 30 },
};

export function normalizeRestaurantSetting(key: string, value: unknown): boolean | number {
    const range = RESTAURANT_AUTOMATION_NUMERIC_RANGES[key];
    if (range) {
        const num = Number.parseInt(String(value), 10);
        if (!Number.isFinite(num)) return range.fallback;
        return Math.max(range.min, Math.min(range.max, num));
    }
    return !!value;
}
