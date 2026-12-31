import type { RanchAutomationConfig } from '../config/ranch-automation';
export {};
export type PlantingStrategy =
  | 'preferred'
  | 'level'
  | 'max_exp'
  | 'max_fert_exp'
  | 'max_profit'
  | 'max_fert_profit'
  | 'bag_priority';

export type BagSeedFallbackStrategy = Exclude<PlantingStrategy, 'bag_priority'>;

export type FertilizerMode = 'both' | 'normal' | 'organic' | 'smart' | 'none' | 'normal_ripen' | 'organic_ripen';

export type FertilizerLandType = 'blue-crystal' | 'purple-gold' | 'gold' | 'black' | 'red' | 'normal';

export interface RestaurantAutomationConfig {
  restaurant_auto_orders: boolean;
  restaurant_auto_simulate_orders: boolean;
  restaurant_auto_restock: boolean;
  restaurant_auto_research: boolean;
  restaurant_auto_speed_research: boolean;
  restaurant_auto_clean_social: boolean;
  restaurant_auto_trust_check: boolean;
  restaurant_auto_friend_interact: boolean;
  restaurant_auto_send_flower: boolean;
  restaurant_flower_friend_gids: string[];
  restaurant_check_min_seconds: number;
  restaurant_check_max_seconds: number;
  restaurant_quiet_enabled: boolean;
  restaurant_quiet_start: string;
  restaurant_quiet_end: string;
  restaurant_auto_trial: boolean;
  restaurant_auto_study: boolean;
  restaurant_auto_staff_claim: boolean;
  restaurant_auto_hire: boolean;
  restaurant_auto_use_takeout: boolean;
  restaurant_event_claim: boolean;
  restaurant_auto_tasks: boolean;
  restaurant_auto_daily_gift: boolean;
  restaurant_auto_build: boolean;
  restaurant_auto_skin: boolean;
  restaurant_auto_share: boolean;
  restaurant_check_seconds: number;
  restaurant_restock_threshold_percent: number;
}

export interface AutomationConfig extends RanchAutomationConfig, RestaurantAutomationConfig {
  farm: boolean;
  farm_harvest_tiangong: boolean;
  farm_push: boolean;
  land_upgrade: boolean;
  friend: boolean;
  friend_auto_accept: boolean;
  friend_help_exp_limit: boolean;
  friend_steal: boolean;
  friend_help: boolean;
  friend_bad: boolean;
  friend_help_protect_dog_ignore_exp_limit: boolean;
  task: boolean;
  fertilizer_gift: boolean;
  fertilizer_buy_organic: boolean;
  fertilizer_buy_normal: boolean;
  mystery_shop_auto_buy: boolean;
  mystery_shop_allow_gold: boolean;
  mystery_shop_allow_coupon: boolean;
  mystery_shop_allow_gold_bean: boolean;
  mystery_shop_allow_diamond: boolean;
  mystery_shop_arrival_notify: boolean;
  mystery_shop_purchase_notify: boolean;
  sell: boolean;
  fertilizer: FertilizerMode;
  fertilizer_multi_season: boolean;
  fertilizer_land_types: FertilizerLandType[];
  fertilizer_smart_seconds: number;
  skip_own_weed_bug: boolean;
  show_manual_fertilizer: boolean;
}

export interface IntervalConfig {
  farm: number;
  farmMin: number;
  farmMax: number;
  friendMin: number;
  friendMax: number;
  helpMin: number;
  helpMax: number;
  stealMin: number;
  stealMax: number;
  [key: string]: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  continueFarm: boolean;
}

export interface AccountConfig {
  automation: AutomationConfig;
  plantingStrategy: PlantingStrategy;
  preferredSeedId: number;
  intervals: IntervalConfig;
  friendQuietHours: QuietHoursConfig;
  knownFriendGids: number[];
  knownFriendGidSyncCooldownSec: number;
  friendsListCacheTtlSec: number;
  friendBlacklist: number[];
  ranchFriendBlacklist: number[];
  plantBlacklist: number[];
  stealDelaySeconds: number;
  plantOrderRandom: boolean;
  plantDelaySeconds: number;
  fertilizerBuyOrganicCount: number;
  fertilizerBuyOrganicThresholdHours: number;
  fertilizerBuyNormalCount: number;
  fertilizerBuyNormalThresholdHours: number;
  fertilizerBuyCheckIntervalMinutes: number;
  /** 每天检查邮箱奖励的时间（0-23 点，默认 10 点）；到点后每天只触发一次。 */
  emailClaimHour: number;
  bagSeedPriority: number[];
  /** 是否为明确排在前面的多格背包种子保留尚未连成布局的空地。 */
  bagSeedMultiLandReservationEnabled: boolean;
  /** seedId -> 允许种植的土地类型。缺 key 视为不限制。 */
  bagSeedLandTypes: Record<string, FertilizerLandType[]>;
  bagSeedFallbackStrategy: BagSeedFallbackStrategy;
  autoAcceptFriendMinLevel: number;
  autoAcceptRequireOwnLevel: boolean;
  autoAcceptHarvestStealEnabled: boolean;
  autoAcceptHarvestStealHarvest: number;
  autoAcceptHarvestStealSteal: number;
}

export interface OfflineReminder {
  channel: string;
  endpoint: string;
  token: string;
  secret: string;
  title: string;
  msg: string;
  offlineDeleteSec: number;
}

export interface UIConfig {
  theme: 'light' | 'dark';
}

export interface LoginSettings {
  wechatQrLogin: boolean;
  qqQrLogin: boolean;
  napCatEndpoint: string;
  napCatSignature: string;
  /**
   * NapCat OpenAuth 插件地址（可选）。
   * 填了就直连插件免扫码换码，不走 miniapp-auth 的取码后注销链路。
   */
  napCatPluginEndpoint?: string;
  /** NapCat OpenAuth 插件访问令牌（可选）。 */
  napCatPluginToken?: string;
}

/** 掉线自动重连（换取新 Code 后自动重连）配置。 */
export interface AutoReconnectConfig {
  /** 总开关：关闭后掉线仍按老逻辑停摆并等待人工扫码。 */
  enabled: boolean;
  /** 单个账号单轮最多尝试换码重连的次数。 */
  maxAttempts: number;
  /** 等待用户扫码的时限（秒）。 */
  scanTimeoutSec: number;
  /** 换码失败后的退避时间（秒）。 */
  retryBackoffSec: number;
  /** 是否缓存微信登录票据，用于后续免扫码换码。 */
  cacheLoginBuffer: boolean;
  /**
   * 同一账号两次推送登录二维码的最小间隔（秒）。
   * 防止账号反复掉线时把手机轰炸成二维码刷屏。
   */
  notifyCooldownSec: number;
}

export interface DeviceInfo {
  os: string;
  clientVersion: string;
  sysSoftware: string;
  network: string;
  memory: string;
  deviceId: string;
  userAgent: string;
}

export interface SystemConfig {
  serverUrl: string;
  clientVersion: string;
  clientVersionUpdatedAt?: number;
  wxClientVersion: string;
  wxClientVersionUpdatedAt?: number;
  platform: string;
  os: string;
  timeZone: string;
  deviceInfo: DeviceInfo;
}

export interface GlobalConfig {
  accountConfigs: Record<string, AccountConfig>;
  defaultAccountConfig: AccountConfig;
  ui: UIConfig;
  loginSettings: LoginSettings;
  offlineReminder: OfflineReminder;
  autoReconnect: AutoReconnectConfig;
  systemConfig: SystemConfig | null;
}
