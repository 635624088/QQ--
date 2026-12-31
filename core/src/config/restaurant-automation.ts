import type { RestaurantAutomationConfig } from '../types/config';
export {};

export const RESTAURANT_AUTOMATION_DEFAULTS: RestaurantAutomationConfig = {
    restaurant_auto_orders: true,
    restaurant_auto_simulate_orders: true,
    restaurant_auto_restock: true,
    restaurant_auto_research: true,
    restaurant_auto_speed_research: false,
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
    restaurant_auto_clean_social: true,
    restaurant_auto_trust_check: true,
    restaurant_auto_friend_interact: true,
    restaurant_auto_send_flower: false,
    restaurant_flower_friend_gids: [] as string[],
    restaurant_check_seconds: 20,
    restaurant_check_min_seconds: 20,
    restaurant_check_max_seconds: 20,
    restaurant_quiet_enabled: false,
    restaurant_quiet_start: '01:00',
    restaurant_quiet_end: '07:30',
    restaurant_restock_threshold_percent: 30,
};

export const RESTAURANT_AUTOMATION_NUMERIC_RANGES: Record<string, { min: number, max: number, fallback: number }> = {
    restaurant_check_seconds: { min: 5, max: 300, fallback: 20 },
    restaurant_check_min_seconds: { min: 10, max: 900, fallback: 20 },
    restaurant_check_max_seconds: { min: 10, max: 900, fallback: 20 },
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
