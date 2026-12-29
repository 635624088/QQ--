export interface MenuItem {
  path: string
  name: string
  label: string
  icon: string
  component: () => Promise<any>
  meta?: {
    fullBleed?: boolean
    gameSpace?: 'ranch' | 'restaurant'
    ranchSection?: 'personal' | 'illustrated' | 'mall' | 'friends' | 'activity'
  }
}

export const menuRoutes: MenuItem[] = [
  {
    path: '',
    name: 'dashboard',
    label: '概览',
    icon: 'i-carbon-dashboard',
    component: () => import('@/views/Dashboard.vue'),
  },
  {
    path: 'personal',
    name: 'personal',
    label: '个人',
    icon: 'i-carbon-sprout',
    component: () => import('@/views/Personal.vue'),
  },
  {
    path: 'illustrated',
    name: 'illustrated',
    label: '图鉴',
    icon: 'i-carbon-book',
    component: () => import('@/views/Illustrated.vue'),
  },
  {
    path: 'activity',
    name: 'activity-center',
    label: '活动',
    icon: 'i-carbon-events',
    component: () => import('@/views/ActivityCenter.vue'),
  },
  {
    path: 'friends',
    name: 'friends',
    label: '好友',
    icon: 'i-carbon-user-multiple',
    component: () => import('@/views/Friends.vue'),
  },
  {
    path: 'analytics',
    name: 'analytics',
    label: '分析',
    icon: 'i-carbon-chart-line',
    component: () => import('@/views/Analytics.vue'),
  },
  {
    path: 'solar-calendar',
    name: 'solar-calendar',
    label: '节令日历',
    icon: 'i-carbon-calendar',
    component: () => import('@/views/SolarCalendar.vue'),
  },
  {
    path: 'game-mall',
    name: 'game-mall',
    label: '游戏商城',
    icon: 'i-carbon-shopping-cart',
    component: () => import('@/views/GameMall.vue'),
  },
  {
    path: 'settings',
    name: 'Settings',
    label: '设置',
    icon: 'i-carbon-settings',
    component: () => import('@/views/Settings.vue'),
  },
]

export const ranchMenuRoutes: MenuItem[] = [
  { path: 'ranch', name: 'ranch-dashboard', label: '概览', icon: 'i-carbon-dashboard', component: () => import('@/views/RanchOverview.vue'), meta: { gameSpace: 'ranch' } },
  { path: 'ranch/personal', name: 'ranch-personal', label: '个人', icon: 'i-carbon-sprout', component: () => import('@/views/Ranch.vue'), meta: { gameSpace: 'ranch', ranchSection: 'personal' } },
  { path: 'ranch/illustrated', name: 'ranch-illustrated', label: '图鉴', icon: 'i-carbon-book', component: () => import('@/views/Ranch.vue'), meta: { gameSpace: 'ranch', ranchSection: 'illustrated' } },
  { path: 'ranch/activity', name: 'ranch-activity-center', label: '活动', icon: 'i-carbon-gift', component: () => import('@/views/Ranch.vue'), meta: { gameSpace: 'ranch', ranchSection: 'activity' } },
  { path: 'ranch/friends', name: 'ranch-friends', label: '好友', icon: 'i-carbon-user-multiple', component: () => import('@/views/Ranch.vue'), meta: { gameSpace: 'ranch', ranchSection: 'friends' } },
  { path: 'ranch/strategy', name: 'ranch-strategy', label: '策略', icon: 'i-carbon-settings-adjust', component: () => import('@/views/RanchStrategy.vue'), meta: { gameSpace: 'ranch' } },
  { path: 'ranch/game-mall', name: 'ranch-game-mall', label: '游戏商城', icon: 'i-carbon-shopping-cart', component: () => import('@/views/Ranch.vue'), meta: { gameSpace: 'ranch', ranchSection: 'mall' } },
  { path: 'ranch/settings', name: 'ranch-Settings', label: '设置', icon: 'i-carbon-settings', component: () => import('@/views/Settings.vue'), meta: { gameSpace: 'ranch' } },
]

export const restaurantMenuRoutes: MenuItem[] = [
  { path: 'restaurant', name: 'restaurant-dashboard', label: '概览', icon: 'i-carbon-dashboard', component: () => import('@/components/restaurant/RestaurantOverviewPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/tasks', name: 'restaurant-tasks', label: '任务', icon: 'i-carbon-task', component: () => import('@/components/restaurant/RestaurantTasksPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/recipes', name: 'restaurant-recipes', label: '菜谱', icon: 'i-carbon-book', component: () => import('@/components/restaurant/RestaurantRecipesPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/staff', name: 'restaurant-staff', label: '工作', icon: 'i-carbon-user-multiple', component: () => import('@/components/restaurant/RestaurantStaffPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/build', name: 'restaurant-build', label: '装修', icon: 'i-carbon-building', component: () => import('@/components/restaurant/RestaurantBuildPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/study', name: 'restaurant-study', label: '好友', icon: 'i-carbon-education', component: () => import('@/components/restaurant/RestaurantStudyPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/events', name: 'restaurant-events', label: '活动', icon: 'i-carbon-gift', component: () => import('@/components/restaurant/RestaurantEventsPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/items', name: 'restaurant-items', label: '仓库', icon: 'i-carbon-box', component: () => import('@/components/restaurant/RestaurantItemsPanel.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/strategy', name: 'restaurant-strategy', label: '策略', icon: 'i-carbon-settings-adjust', component: () => import('@/views/RestaurantStrategy.vue'), meta: { gameSpace: 'restaurant' } },
  { path: 'restaurant/settings', name: 'restaurant-Settings', label: '设置', icon: 'i-carbon-settings', component: () => import('@/views/Settings.vue'), meta: { gameSpace: 'restaurant' } },
]

export const allMenuRoutes = [...menuRoutes, ...ranchMenuRoutes, ...restaurantMenuRoutes]
export function getSpaceMenu(space: 'farm' | 'ranch' | 'restaurant') {
  if (space === 'ranch') return ranchMenuRoutes
  if (space === 'restaurant') return restaurantMenuRoutes
  return menuRoutes
}
