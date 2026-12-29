import type { ActivityGameplayModule, ResolvedActivityGameplay } from './types'
import type { ActivityDirectoryItemDto, ActivityGameplayKey } from '@/stores/activity-center'
import { charityGameplay } from './charity'
import { newActGameplay } from './newact'
import { petGameplay } from './pet'
import { qingMeiGameplay } from './qingmei'
import { qixiGameplay } from './qixi'
import { stellarGameplay } from './stellar'
import { weatherGameplay } from './weather'

const gameplayModules: Record<ActivityGameplayKey, ActivityGameplayModule> = {
  muge: { key: 'muge', defaultTab: 'muge', tabs: ['muge', 'muge2'] },
  pet: petGameplay,
  wish: { key: 'wish', defaultTab: 'wish', tabs: ['wish'] },
  milk: { key: 'milk', defaultTab: 'milk', tabs: ['milk'] },
  happy: { key: 'happy', defaultTab: 'happy', tabs: ['happy'] },
  stellar: stellarGameplay,
  qixi: qixiGameplay,
  qingmei: qingMeiGameplay,
  charity: charityGameplay,
  weather: weatherGameplay,
  winter: { key: 'winter', defaultTab: 'snowShop', tabs: ['snowShop', 'snowShare', 'sichuanPass', 'boomPass'] },
  newact: newActGameplay,
}

function inferGameplayKey(activity: ActivityDirectoryItemDto): ActivityGameplayKey | null {
  if (activity.detailTarget === 'wish' || activity.detailTarget === 'happy')
    return activity.detailTarget
  if (activity.gameplayKey)
    return activity.gameplayKey
  if (activity.detailTarget === 'pet' || activity.activityIds.some(id => ['2026090100', '2026090101', '2026090102', '2026090103'].includes(id)))
    return 'pet'
  if (activity.detailTarget === 'weather')
    return 'weather'
  if (activity.detailTarget === 'charity')
    return 'charity'
  if (activity.detailTarget === 'snowShop' || activity.detailTarget === 'snowShare' || activity.detailTarget === 'sichuanPass' || activity.detailTarget === 'boomPass')
    return 'winter'
  if (activity.detailTarget === 'reunion' || activity.detailTarget === 'newcomer' || activity.detailTarget === 'opening')
    return 'newact'
  if (activity.detailTarget === 'muge2')
    return 'muge'
  if (activity.detailTarget === 'qixi')
    return 'qixi'
  if (activity.detailTarget === 'qingmei')
    return 'qingmei'
  if (activity.detailTarget)
    return 'stellar'

  const activityIds = new Set(activity.activityIds.map(id => id.trim()))
  if (['2026072700', '2026072701'].some(id => activityIds.has(id)))
    return 'stellar'
  if (['2026070300', '2026070301', '2026070302', '2026070303', '2026070304', '2026070305'].some(id => activityIds.has(id)))
    return 'weather'
  if (['2026081800', '2026081801', '2026081802'].some(id => activityIds.has(id)))
    return 'qixi'
  if (['2026081200', '2026081201', '2026081202'].some(id => activityIds.has(id)))
    return 'qingmei'
  if (['2026090900', '2026090901'].some(id => activityIds.has(id)))
    return 'charity'
  if (['2026122200', '2026122201', '2026122202', '2026122204', '2026122205', '2026122500', '2026122501', '2026123000', '2026123001'].some(id => activityIds.has(id)))
    return 'winter'
  if (['2026122600', '2026122601'].some(id => activityIds.has(id)))
    return 'muge'
  if (['2026122900', '2026122901', '2026123100', '2026123101', '2026122800', '2026122801'].some(id => activityIds.has(id)))
    return 'newact'

  const name = activity.name.trim()
  if (name.includes('雨落成诗'))
    return 'weather'
  if (name.includes('鹊桥寄情'))
    return 'qixi'
  if (name.includes('青梅') || name.includes('青酿'))
    return 'qingmei'
  if (name.includes('公益小红花'))
    return 'charity'
  if (name.includes('雪乡围炉') || name.includes('川蜀纪行'))
    return 'winter'
  if (name.includes('餐厅相聚') || name.includes('新手红包') || name.includes('开业大吉'))
    return 'newact'
  if (name.includes('牧歌初启'))
    return 'muge'
  if (/千星|星砂|星宿|节令/.test(name))
    return 'stellar'
  return null
}

export function resolveActivityGameplay(activity: ActivityDirectoryItemDto): ResolvedActivityGameplay | null {
  const gameplayKey = inferGameplayKey(activity)
  if (!gameplayKey)
    return null
  const module = gameplayModules[gameplayKey]
  if (!module)
    return null
  const entryTab = activity.detailTarget && module.tabs.includes(activity.detailTarget)
    ? activity.detailTarget
    : activity.gameplayTargets.find(tab => module.tabs.includes(tab)) || module.defaultTab
  return { module, entryTab, activity }
}

export function activityHasGameplay(activity: ActivityDirectoryItemDto) {
  return resolveActivityGameplay(activity) !== null
}
