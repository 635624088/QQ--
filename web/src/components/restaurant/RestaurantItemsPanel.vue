<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, onMounted, reactive, watch } from 'vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useRestaurantStore } from '@/stores/restaurant'
import { useToastStore } from '@/stores/toast'

const accountStore = useAccountStore()
const restaurantStore = useRestaurantStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { pages, loadingPage, busy, error } = storeToRefs(restaurantStore)
const data = computed(() => pages.value.items)
const items = computed<any[]>(() => data.value?.items || [])
const amounts = reactive<Record<number, number>>({})

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'items', force) }
async function useItem(item: any, count: number) {
  if (!currentAccountId.value || count <= 0) return
  try {
    await restaurantStore.operate(currentAccountId.value, 'useItem', { itemId: Number(item.itemId), count: Math.min(Number(item.count), Math.floor(count)) })
    toast.success(`已使用 ${item.name} ×${Math.min(Number(item.count), Math.floor(count))}`)
    await load()
  }
  catch { toast.error(restaurantStore.error || '使用道具失败') }
}
function all(item: any) { void useItem(item, Number(item.count)) }
function one(item: any) { void useItem(item, 1) }

watch(currentAccountId, () => { void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看餐厅道具" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-box text-amber-600" />餐厅仓库 / 使用道具</h3><p class="mt-1 text-xs text-gray-500">外卖道具可直接在餐厅使用；好友餐厅道具需要指定好友餐厅目标。</p></div>
          <NButton size="small" :loading="loadingPage === 'items'" @click="load()"><span class="i-carbon-renew" />刷新背包</NButton>
        </div>
      </div>
      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'items' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取餐厅道具…</div>
      <EmptyState v-else-if="data && !items.length" title="背包里没有餐厅可用道具" description="已核对背包：当前确实没有外卖、餐厅垃圾等可用道具；完成「开业大吉」等餐厅任务领取奖励后会自动显示在这里" icon="i-carbon-box" />
      <section v-else-if="data" class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          <article v-for="item in items" :key="item.itemId" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
            <div class="flex items-center gap-3">
              <div class="h-12 w-12 flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-800"><img v-if="item.image" :src="item.image" :alt="item.name" class="h-full w-full object-contain"></div>
              <div class="min-w-0"><div class="truncate text-sm font-bold">{{ item.name }}</div><div class="text-xs text-gray-500">数量 {{ item.count }} · {{ item.effect }} · {{ item.scene }}</div></div>
            </div>
            <div class="mt-3 flex flex-wrap items-center gap-2">
              <input v-model.number="amounts[item.itemId]" type="number" min="1" :max="item.count" class="w-20 rounded border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900" placeholder="数量">
              <NButton size="tiny" :disabled="busy || !amounts[item.itemId]" @click="useItem(item, Number(amounts[item.itemId]))">使用</NButton>
              <NButton size="tiny" type="primary" :disabled="busy" @click="one(item)">使用 1 个</NButton>
              <NButton size="tiny" :disabled="busy" @click="all(item)">一键全部</NButton>
            </div>
          </article>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
