export interface RstDish {
    dish_id: number;
    dish_type: string;
    cuisine_id: number;
    cond?: string;
    name: string;
    icon?: string;
    dining_time?: number;
    cook_time?: number;
    buy_price?: string;
    sell_price?: string;
    recycle_price?: string;
    exp?: number;
    description?: string;
    proficiency_cap?: number;
    research_cost?: string;
    ingredient_count?: number;
    candidate_ingredients?: string;
    study_time_ms?: number;
    hint_cost?: string;
}
export interface RstFurnitureSkin {
    id: number;
    furniture_id: number;
    isDisabled?: boolean;
    score?: number;
}
export interface RstFurniture {
    id: number;
    furniture_type: string;
    score: number;
    default_skins?: string;
    default_direction?: string;
    direction_mask?: number;
    canDrag?: boolean;
    isNoraml?: boolean;
    place_layer?: number;
    stateMap?: string;
    grid_size?: { width: number, height: number };
    default_block_mask?: number;
    points?: string;
}
export interface RstFurnitureLevelNeed {
    furniture_type: string;
    level: number;
    count: number;
    cond?: string;
    items_need?: string;
}
export interface RstExpansion {
    times: number;
    size: number;
    conds?: string;
    items?: string;
    score?: number;
    max_axis_diff?: number;
}
