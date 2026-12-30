<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import RunLogCard from '@/components/RunLogCard.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import RestaurantCheckSchedulePanel from '@/components/restaurant/RestaurantCheckSchedulePanel.vue'
import RestaurantTablesPanel from '@/components/restaurant/RestaurantTablesPanel.vue'
import { useAccountStore } from '@/stores/account'
import { useRestaurantStore } from '@/stores/restaurant'
import { useToastStore } from '@/stores/toast'

const accountStore = useAccountStore()
const restaurantStore = useRestaurantStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { pages, loadingPage, busy, error } = storeToRefs(restaurantStore)
const data = computed(() => pages.value.overview)
const current = computed(() => data.value?.exists !== false)
const profile = computed(() => data.value?.profile || {})
const restaurant = computed(() => data.value?.restaurant || {})
const orders = computed<any[]>(() => restaurant.value.open_orders || [])
const mainSlots = computed<any[]>(() => restaurant.value.dish_slots?.main_slot || [])
const sideSlots = computed<any[]>(() => restaurant.value.dish_slots?.side_slot || [])
const staffs = computed<any[]>(() => restaurant.value.staffs || [])
const assets = computed<any[]>(() => data.value?.assets || [])
const now = ref(Date.now())
let timer: number | undefined

function dishName(id: any) {
  const num = Number(id) || 0
  if (!num) return '—'
  return (data.value?.dishes || []).find((row: any) => Number(row.dishId) === num)?.name || `菜品 #${num}`
}
function formatAssetCount(value: any) {
  return Number(value || 0).toLocaleString('zh-CN')
}
function assetIcon(id: number) {
  return ({ 1034: 'i-fas-coins text-yellow-500', 1036: 'i-fas-ticket-alt text-emerald-500', 1035: 'i-fas-clock text-sky-500', 1004: 'i-fas-gem text-cyan-500' } as Record<number, string>)[Number(id)] || 'i-fas-coins text-amber-500'
}
const expPercent = computed(() => {
  const current = Number(profile.value.currentExp || 0)
  const next = Number(profile.value.nextExp || 0)
  const value = Number(profile.value.exp || 0)
  return next > current ? Math.max(0, Math.min(100, Math.round((value - current) / (next - current) * 100))) : 100
})
const readyOrders = computed(() => orders.value.filter(order => Number(order.checkout_at_ms) > 0 && Number(order.checkout_at_ms) <= now.value).length)
const newOrders = computed(() => orders.value.filter(order => Number(order.order_id) === 0).length)
const slots = computed(() => [...mainSlots.value, ...sideSlots.value])
const metrics = computed(() => [
  { label: '待下单', value: newOrders.value, icon: 'i-carbon-shopping-cart' },
  { label: '待结账', value: readyOrders.value, icon: 'i-carbon-receipt' },
  { label: '员工', value: staffs.value.length, icon: 'i-carbon-user-multiple' },
  { label: '在学偷师', value: (data.value?.study || []).filter((row: any) => Number(row.state) === 1).length, icon: 'i-carbon-education' },
])

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'overview', force) }
async function run(action: string, input: any, message: string) {
  if (!currentAccountId.value) return
  try {
    await restaurantStore.operate(currentAccountId.value, action, input)
    toast.success(message)
    await restaurantStore.load(currentAccountId.value, 'overview', true)
  }
  catch { toast.error(restaurantStore.error || '操作失败') }
}
async function processOrders() {
  const payload = orders.value.map((row: any) => ({
    place_id: Number(row.place_id), client_order_id: Number(row.client_order_id),
    order_id: Number(row.order_id), checkout_at_ms: Number(row.checkout_at_ms),
  }))
  const place = payload.filter(row => !row.order_id && row.place_id && row.client_order_id).map(({ place_id, client_order_id }) => ({ place_id, client_order_id }))
  const checkout = payload.filter(row => row.order_id && row.checkout_at_ms > 0 && row.checkout_at_ms <= now.value).map(row => row.order_id)
  if (!place.length && !checkout.length) { toast.info('当前没有需要上菜或结账的订单'); return }
  await run('processOrders', { orders: place, checkoutOrderIds: checkout, timestamp: now.value }, `已处理 ${place.length + checkout.length} 个订单`)
}
async function claimDailyGift() {
  if (!currentAccountId.value) return
  try {
    const n = await restaurantStore.operate(currentAccountId.value, 'claimDailyGift', {})
    toast.success(Number(n) ? `已领取 ${n} 个每日礼包` : '今日每日礼包已领取或暂未开放')
    await load()
  } catch { toast.error(restaurantStore.error || '领取每日礼包失败') }
}
async function claimShareGift() {
  if (!currentAccountId.value) return
  try {
    const n = await restaurantStore.operate(currentAccountId.value, 'claimShareGift', { force: true })
    toast.success(Number(n) ? `已领取 ${n} 项分享礼包` : '今日分享礼包已领取或暂不可用')
    await load()
  } catch { toast.error(restaurantStore.error || '领取分享礼包失败') }
}
async function claimEvents() {
  if (!currentAccountId.value) return
  try {
    const n = await restaurantStore.claimEvents(currentAccountId.value)
    toast.success(n ? `已领取 ${n} 项活动奖励` : '没有可领取的活动奖励')
    await load()
  }
  catch { toast.error(restaurantStore.error || '活动领奖失败') }
}

watch(currentAccountId, () => { void load() })
onMounted(() => { void load(); timer = window.setInterval(() => now.value = Date.now(), 1000) })
onBeforeUnmount(() => { if (timer) window.clearInterval(timer) })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8">
      <EmptyState title="请先选择账号" description="在左侧选择账号后查看餐厅" icon="i-carbon-user-avatar" />
    </div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 class="flex items-center gap-2 text-lg font-bold">
              <span class="i-carbon-restaurant text-amber-600" />
              {{ profile.name || '我的餐厅' }}
              <small class="text-sm text-gray-500 font-normal">Lv.{{ profile.level || 0 }} · {{ profile.cuisineName || '未选菜系' }}</small>
            </h3>
            <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {{ profile.cuisineName || '尚未选择菜系' }} · 员工上限 {{ profile.employeeLimit || 0 }} · 装修评分 {{ restaurant.score?.total_score || 0 }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <NButton size="small" :loading="loadingPage === 'overview'" @click="load()"><span class="i-carbon-renew" />刷新</NButton>
            <NButton size="small" @click="claimEvents"><span class="i-carbon-gift" />领取活动奖励</NButton>
            <NButton size="small" @click="claimDailyGift"><span class="i-carbon-gift" />每日礼包</NButton>
            <NButton size="small" @click="claimShareGift"><span class="i-carbon-share" />分享礼包</NButton>
            <NButton size="small" :disabled="busy" @click="run('restockDish', { all: true }, '已请求补货')"><span class="i-carbon-refresh" />一键补货</NButton>
            <NButton size="small" type="primary" :disabled="busy" @click="processOrders"><span class="i-carbon-restaurant" />上菜 / 结账</NButton>
          </div>
        </div>
        <div class="mt-4">
          <div class="mb-1 flex justify-between text-xs text-gray-500">
            <span>餐厅经验</span><span>{{ profile.exp || 0 }} / {{ profile.nextExp || '-' }}</span>
          </div>
          <div class="h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
            <div class="h-full rounded-full bg-amber-500" :style="{ width: `${expPercent}%` }" />
          </div>
        </div>
        <div class="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div v-for="item in metrics" :key="item.label" class="rounded-xl bg-gray-50 p-3 dark:bg-gray-800/50">
            <div class="flex items-center gap-2 text-xs text-gray-500"><span :class="item.icon" />{{ item.label }}</div>
            <div class="mt-1 text-xl font-bold">{{ item.value }}</div>
          </div>
        </div>
      </div>

      <section v-if="assets.length" class="farm-card rounded-2xl p-4 sm:p-5">
        <h4 class="mb-3 flex items-center gap-2 font-bold"><span class="i-carbon-wallet text-amber-600" />资产</h4>
        <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div v-for="asset in assets" :key="asset.id" class="rounded-xl bg-gray-50 p-3 dark:bg-gray-800/50">
            <div class="flex items-center gap-2 text-xs text-gray-500">
              <img v-if="asset.image" :src="asset.image" class="h-5 w-5 object-contain" alt="">
              <span v-else class="inline-flex h-5 w-5 items-center justify-center" :class="assetIcon(asset.id)" />
              <span>{{ asset.name || `货币 #${asset.id}` }}</span>
            </div>
            <div class="mt-1 text-xl font-bold" :title="String(asset.count)">{{ formatAssetCount(asset.count) }}</div>
          </div>
        </div>
      </section>

      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'overview' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取餐厅…</div>
      <EmptyState v-else-if="data && !current" title="餐厅尚未开业" description="在游戏内完成餐厅开业后，再返回这里读取" icon="i-carbon-restaurant" />

      <template v-else-if="data">
        <RestaurantCheckSchedulePanel />
        <RestaurantTablesPanel :tables="data.tables || []" :extra-orders="data.extraOrders || []" :stats="data.tableStats" :bounds="data.tableBounds" :now="now" />
        <div class="grid gap-4 lg:grid-cols-2">
          <section class="farm-card rounded-2xl p-4 sm:p-5">
            <h4 class="mb-3 font-bold"><span class="i-carbon-receipt mr-2" />当前订单 <small class="text-gray-500 font-normal">{{ orders.length }}</small></h4>
            <EmptyState v-if="!orders.length" title="暂时没有顾客订单" description="顾客到店后会自动出现在这里" icon="i-carbon-receipt" />
            <div v-else class="space-y-2">
              <div v-for="order in orders" :key="order.order_id || `${order.place_id}-${order.client_order_id}`" class="flex items-center justify-between rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700">
                <div>
                  <div class="font-medium">座位 {{ order.place_id }} · 订单 #{{ order.order_id || '待下单' }}</div>
                  <div class="mt-1 text-xs text-gray-500">主菜 {{ dishName(order.main_dish_id) }} · 配餐 {{ dishName(order.side_dish_id) }} · 结账 {{ order.checkout_at_ms ? new Date(order.checkout_at_ms).toLocaleTimeString() : '待上菜' }}</div>
                </div>
                <span class="text-xs" :class="Number(order.order_id) === 0 ? 'text-amber-600' : Number(order.checkout_at_ms) <= now ? 'text-green-600' : 'text-gray-500'">
                  {{ Number(order.order_id) === 0 ? '待下单' : Number(order.checkout_at_ms) <= now ? '可结账' : '用餐中' }}
                </span>
              </div>
            </div>
          </section>
          <section class="farm-card rounded-2xl p-4 sm:p-5">
            <h4 class="mb-3 font-bold"><span class="i-carbon-restaurant mr-2" />菜品库存</h4>
            <EmptyState v-if="!slots.length" title="还没有上架菜品" description="到菜谱页选择已掌握的菜品上架" icon="i-carbon-restaurant" />
            <div v-else class="space-y-3">
              <div v-for="slot in slots" :key="`${slot.slot_type}-${slot.slot_id}`" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
                <div class="flex justify-between text-sm">
                  <span class="font-medium">{{ slot.slot_type === 1 ? '主餐' : '配餐' }}槽 {{ slot.slot_id }}</span>
                  <span class="text-xs text-gray-500">#{{ slot.dish_id || '未上架' }}</span>
                </div>
                <div class="mt-2 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
                  <div class="h-full rounded-full bg-orange-400" :style="{ width: `${slot.capacity ? Math.min(100, Number(slot.remaining) / Number(slot.capacity) * 100) : 0}%` }" />
                </div>
                <div class="mt-1 flex justify-between text-xs text-gray-500"><span>剩余 {{ slot.remaining }} 份</span><span>上限 {{ slot.capacity }} 份</span></div>
              </div>
            </div>
          </section>
        </div>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold"><span class="i-carbon-user-multiple mr-2" />员工状态 <small class="text-gray-500 font-normal">{{ staffs.length }}</small></h4>
          <EmptyState v-if="!staffs.length" title="还没有员工" description="到工作页招聘员工或雇佣好友" icon="i-carbon-user-multiple" />
          <div v-else class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <div v-for="staff in staffs" :key="staff.staff_id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex items-center justify-between text-sm"><strong>{{ staff.profile?.name || `员工 #${staff.staff_id}` }}</strong><span class="text-xs text-gray-500">{{ staff.job === 1 ? '厨师' : staff.job === 2 ? '服务员' : staff.job === 3 ? '保安' : '员工' }}</span></div>
              <div class="mt-1 text-xs text-gray-500">{{ (staff.buffs || []).map((b: any) => b.name).filter(Boolean).join('、') || '无特殊加成' }}</div>
              <div class="mt-1 text-xs text-gray-500">{{ staff.end_at ? `剩余 ${new Date(staff.end_at * 1000).toLocaleString()}` : '长期员工' }}</div>
            </div>
          </div>
        </section>
      </template>
      <RunLogCard module="restaurant" />
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
