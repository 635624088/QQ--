import type { ActivityGameplayModule } from '../types'

/**
 * 2026-12-28/29 新上线活动：餐厅相聚 / 新手红包 / 开业大吉。
 * 三个活动的领取指令尚未完全逆向，页面只做只读展示。
 */
export const newActGameplay: ActivityGameplayModule = {
  key: 'newact',
  defaultTab: 'reunion',
  tabs: ['reunion', 'newcomer', 'opening'],
}
