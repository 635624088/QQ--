export {};
export interface Account {
  id: string;
  name: string;
  code: string;
  platform: string;
  uin: string;
  qq: string;
  avatar: string;
  nick?: string;
  /** 微信扫码登录后缓存的登录票据，用于掉线时免扫码换取新 Code。 */
  loginBuffer?: string;
  /** 应用宝渠道的独立设备身份，callback 会校验 guid 是否已登记；重扫时复用。 */
  deviceGuid?: string;
  deviceQimei36?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AccountsData {
  accounts: Account[];
  nextId: number;
}
