<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, onMounted, watch } from 'vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import RestaurantRoomView2D5 from './RestaurantRoomView2D5.vue'
import { useAccountStore } from '@/stores/account'
import { useRestaurantStore } from '@/stores/restaurant'
import { useToastStore } from '@/stores/toast'

const accountStore = useAccountStore()
const restaurantStore = useRestaurantStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { pages, loadingPage, busy, error } = storeToRefs(restaurantStore)
const data = computed(() => pages.value.build)
const layoutSet = computed(() => data.value?.layoutSet?.layout_set || {})
const briefs = computed<any[]>(() => layoutSet.value.briefs || [])
const products = computed<any[]>(() => data.value?.layoutSet?.products || [])
const activeLayout = computed(() => data.value?.layout?.layout || null)
const furnitureConfig = computed<any[]>(() => data.value?.furniture || [])
const furnitureMap = computed(() => new Map(furnitureConfig.value.map((row: any) => [Number(row.id), row])))
const placed = computed<any[]>(() => activeLayout.value?.furnitures || [])
const expansion = computed(() => data.value?.expansion || {})
const expansionConfigs = computed<any[]>(() => data.value?.expansions || [])
const nextExpansion = computed(() => expansionConfigs.value.find(row => Number(row.times) === Number(expansion.value.count || 0) + 1))
const levelNeeds = computed<any[]>(() => data.value?.furnitureLevelNeeds || [])
const score = computed(() => Number(activeLayout.value?.total_score || data.value?.layout?.score || 0))
const furnitureName = (id: any) => furnitureMap.value.get(Number(id))?.furniture_type || `家具 #${id}`

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'build', force) }
async function run(action: string, input: any, message: string) {
  if (!currentAccountId.value) return
  try { await restaurantStore.operate(currentAccountId.value, action, input); toast.success(message); await load() }
  catch { toast.error(restaurantStore.error || '装修操作失败') }
}
async function upgrade(furniture: any) { await run('upgradeFurniture', { instanceId: Number(furniture.instance_id) }, `已升级 ${furnitureName(furniture.item_id)}`) }
async function switchLayout(layout: any) { await run('switchLayout', { layoutId: Number(layout.layout_id) }, `已切换到 ${layout.name}`) }
async function buyLayout(product: any) {
  const costs = (product.buy_costs || []).map((row: any) => ({ id: Number(row.id), count: Number(row.count) }))
  await run('buyLayout', { layoutId: Number(product.layout_id), expectedCosts: costs }, `已购买布局 #${product.layout_id}`)
}
async function expand() { await run('expandLayout', { xCells: 1, yCells: 1 }, '已尝试扩建餐厅') }
function nextFurnitureNeed(furniture: any) {
  return levelNeeds.value.find(row => row.furniture_type === furnitureName(furniture.item_id) && Number(row.level) === Number(furniture.level || 1) + 1)
}

watch(currentAccountId, () => { void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看装修" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-building text-amber-600" />餐厅装修</h3><p class="mt-1 text-xs text-gray-500">布局 {{ briefs.length }} 套 · 当前家具 {{ placed.length }} 件 · 装修评分 {{ score }}</p></div>
          <NButton size="small" :loading="loadingPage === 'build'" @click="load()"><span class="i-carbon-renew" />刷新装修</NButton>
        </div>
        <div class="mt-4 grid gap-2 sm:grid-cols-3">
          <div class="rounded-xl bg-gray-50 p-3 dark:bg-gray-800/50"><div class="text-xs text-gray-500">扩建进度</div><div class="text-xl font-bold">{{ expansion.count || 0 }} 次</div><div class="mt-1 text-xs text-gray-500">范围 {{ expansion.x || 0 }} × {{ expansion.y || 0 }}</div></div>
          <div class="rounded-xl bg-gray-50 p-3 dark:bg-gray-800/50"><div class="text-xs text-gray-500">下一扩建</div><div class="text-xl font-bold">{{ nextExpansion ? `${nextExpansion.size || 1} 格` : '已满级' }}</div><div class="mt-1 text-xs text-gray-500">{{ nextExpansion?.conds || '无额外条件' }}</div></div>
          <div class="flex items-end"><NButton type="primary" :disabled="busy || !nextExpansion" @click="expand">扩建一次</NButton></div>
        </div>
      </div>
      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'build' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取装修…</div>
      <template v-else-if="data">
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">布局方案</h4>
          <EmptyState v-if="!briefs.length && !products.length" title="还没有布局" description="先在游戏内创建或购买餐厅布局" icon="i-carbon-layout" />
          <div v-else class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <article v-for="layout in briefs" :key="layout.layout_id" class="rounded-xl border p-3" :class="layout.active ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/10' : 'border-gray-200 dark:border-gray-700'">
              <div class="flex items-center justify-between gap-2"><strong>{{ layout.name || `布局 #${layout.layout_id}` }}</strong><span v-if="layout.active" class="text-xs text-amber-600">使用中</span></div>
              <div class="mt-1 text-xs text-gray-500">ID {{ layout.layout_id }} · 保存版本 {{ layout.version || 0 }}</div>
              <div class="mt-2"><NButton v-if="!layout.active" size="tiny" :disabled="busy" @click="switchLayout(layout)">切换</NButton></div>
            </article>
            <article v-for="product in products.filter((row: any) => !briefs.some((b: any) => Number(b.layout_id) === Number(row.layout_id)))" :key="`product-${product.layout_id}`" class="rounded-xl border border-dashed border-gray-300 p-3 dark:border-gray-600">
              <div class="flex items-center justify-between gap-2"><strong>布局 #{{ product.layout_id }}</strong><span class="text-xs" :class="product.unlocked ? 'text-green-600' : 'text-gray-500'">{{ product.unlocked ? '已解锁' : '未解锁' }}</span></div>
              <div class="mt-1 text-xs text-gray-500">{{ (product.unmet_conds || []).map((cond: any) => cond.type).join('、') || (product.buy_costs || []).map((cost: any) => `#${cost.id}×${cost.count}`).join('、') || '可购买' }}</div>
              <div class="mt-2"><NButton v-if="!product.unlocked" size="tiny" :disabled="busy" @click="buyLayout(product)">购买</NButton></div>
            </article>
          </div>
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">2.5D 房间布置 <small class="font-normal text-gray-500">等距视图 · 桌位按用餐状态着色</small></h4>
          <EmptyState v-if="!placed.length" title="当前布局没有家具" description="摆放桌椅、灶台等家具后即可看到 2.5D 房间效果" icon="i-carbon-furniture" />
          <RestaurantRoomView2D5 v-else :furnitures="placed" :furniture-configs="furnitureConfig" :expansion="expansion" />
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">当前布局家具 <small class="font-normal text-gray-500">{{ activeLayout?.name || '当前布局' }} · {{ placed.length }} 件</small></h4>
          <EmptyState v-if="!placed.length" title="当前布局没有家具" description="在游戏装修界面摆放桌椅、灶台等家具后，可在这里升级" icon="i-carbon-furniture" />
          <div v-else class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <article v-for="item in placed" :key="item.instance_id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex items-center justify-between gap-2"><strong>{{ furnitureName(item.item_id) }}</strong><span class="text-xs text-gray-500">Lv.{{ item.level || 1 }}</span></div>
              <div class="mt-1 text-xs text-gray-500">评分 {{ furnitureMap.get(Number(item.item_id))?.score || 0 }} · 实例 #{{ item.instance_id }}</div>
              <div v-if="nextFurnitureNeed(item)" class="mt-1 text-xs text-gray-500">升级条件：{{ nextFurnitureNeed(item)?.cond || '无' }} · {{ nextFurnitureNeed(item)?.items_need || '' }}</div>
              <div class="mt-2"><NButton size="tiny" type="primary" :disabled="busy" @click="upgrade(item)">升级</NButton></div>
            </article>
          </div>
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">装修家具图鉴 <small class="font-normal text-gray-500">{{ furnitureConfig.length }} 种</small></h4>
          <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <div v-for="row in furnitureConfig.slice(0, 24)" :key="row.id" class="rounded-xl border border-gray-200 p-2 text-xs dark:border-gray-700"><strong>{{ row.furniture_type }}</strong> <span class="text-gray-500">#{{ row.id }} · 分 {{ row.score }}</span></div>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
