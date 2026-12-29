<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useRestaurantStore } from '@/stores/restaurant'
import { useToastStore } from '@/stores/toast'

const accountStore = useAccountStore()
const restaurantStore = useRestaurantStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { pages, loadingPage, busy, error } = storeToRefs(restaurantStore)
const data = computed(() => pages.value.recipes)
const dishes = computed<any[]>(() => data.value?.dishes || [])
const cuisines = computed<any[]>(() => data.value?.cuisines || [])
const mainSlots = computed<any[]>(() => data.value?.slots?.main_slot || [])
const sideSlots = computed<any[]>(() => data.value?.slots?.side_slot || [])
const activeType = ref<'主餐' | '配餐' | '全部'>('主餐')
const activeCuisine = ref(0)
const keyword = ref('')
const selectedSlot = ref(0)

const filtered = computed(() => dishes.value.filter((dish) => {
  if (activeType.value !== '全部' && dish.type !== activeType.value) return false
  if (activeCuisine.value && Number(dish.cuisineId) !== activeCuisine.value) return false
  if (keyword.value && !`${dish.name} ${dish.dishId}`.includes(keyword.value.trim())) return false
  return true
}))
const slots = computed(() => [...mainSlots.value, ...sideSlots.value])
const stateText = (dish: any) => ['未知', '可研发', '已掌握', '等级不足', '研发中'][Number(dish.recipeState)] || '未知'
const stateClass = (dish: any) => Number(dish.recipeState) === 2 ? 'text-green-600' : Number(dish.recipeState) === 4 ? 'text-amber-600' : Number(dish.recipeState) === 1 ? 'text-blue-600' : 'text-gray-400'
function slotName(slot: any) { return `${slot.slot_type === 1 ? '主餐' : '配餐'}槽 ${slot.slot_id}` }

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'recipes', force) }
async function run(action: string, input: any, message: string) {
  if (!currentAccountId.value) return
  try {
    await restaurantStore.operate(currentAccountId.value, action, input)
    toast.success(message)
    await load()
  }
  catch { toast.error(restaurantStore.error || '操作失败') }
}
async function research(dish: any) { await run('researchRecipe', { dishId: dish.dishId }, `开始研发 ${dish.name}`) }
async function speedUp(dish: any) { await run('speedUpResearch', { dishId: dish.dishId, count: 1 }, `已加速 ${dish.name}`) }
async function replaceDish(dish: any) {
  const slotId = selectedSlot.value || (dish.type === '主餐' ? mainSlots.value[0]?.slot_id : sideSlots.value[0]?.slot_id)
  if (!slotId) { toast.info('当前没有可上架的槽位'); return }
  await run('replaceDish', { slotId, dishId: dish.dishId }, `已将 ${dish.name} 换到槽位 ${slotId}`)
}
async function restock(slot: any) {
  const count = Math.max(1, Number(slot.capacity) - Number(slot.remaining))
  await run('restockDish', { slotId: slot.slot_id, dishId: slot.dish_id, count }, `已补货 ${slotName(slot)}`)
}
async function selectCuisine(cuisineId: number) {
  if (!cuisineId || cuisineId === Number(data.value?.cuisineId)) return
  await run('selectCuisine', { cuisineId }, '已切换菜系')
}

watch(currentAccountId, () => { activeCuisine.value = 0; void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看菜谱" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-book text-amber-600" />菜谱 <small class="text-sm text-gray-500 font-normal">{{ data?.cuisine?.name || '未选菜系' }} · 已掌握 {{ dishes.filter((dish: any) => Number(dish.recipeState) === 2).length }} 道</small></h3>
            <p class="mt-1 text-xs text-gray-500">研发新菜、给已掌握菜品换槽和补货；自动研发可在餐厅策略中开启。</p>
          </div>
          <NButton size="small" :loading="loadingPage === 'recipes'" @click="load()"><span class="i-carbon-renew" />刷新菜谱</NButton>
        </div>
        <div class="mt-4 flex flex-wrap gap-2">
          <button v-for="type in (['主餐', '配餐', '全部'] as const)" :key="type" class="rounded-full px-3 py-1 text-xs" :class="activeType === type ? 'bg-amber-500 text-white' : 'bg-gray-100 dark:bg-gray-800'" @click="activeType = type">{{ type }}</button>
          <select v-model.number="activeCuisine" class="rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900">
            <option :value="0">全部菜系</option>
            <option v-for="cuisine in cuisines" :key="cuisine.cuisine_id" :value="Number(cuisine.cuisine_id)">{{ cuisine.name }}</option>
          </select>
          <input v-model="keyword" class="min-w-32 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900" placeholder="搜索菜名或菜品 ID">
        </div>
        <div class="mt-3 flex flex-wrap gap-2 text-xs">
          <span v-for="cuisine in cuisines" :key="cuisine.cuisine_id" class="rounded-full border border-gray-200 px-2 py-1" :class="{ 'border-amber-400 text-amber-600': Number(cuisine.cuisine_id) === Number(data?.cuisineId) }">
            {{ cuisine.name }}
            <button v-if="Number(cuisine.cuisine_id) !== Number(data?.cuisineId)" class="ml-1 text-[10px] text-blue-600" @click="selectCuisine(Number(cuisine.cuisine_id))">切换</button>
          </span>
        </div>
      </div>

      <section class="farm-card rounded-2xl p-4 sm:p-5">
        <h4 class="mb-3 font-bold">已上架菜品</h4>
        <EmptyState v-if="!slots.length" title="当前没有菜品槽位" description="提升餐厅等级后解锁更多槽位" icon="i-carbon-restaurant" />
        <div v-else class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div v-for="slot in slots" :key="`${slot.slot_type}-${slot.slot_id}`" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
            <div class="flex items-center justify-between text-sm"><strong>{{ slotName(slot) }}</strong><span class="text-xs text-gray-500">#{{ slot.dish_id || '未上架' }}</span></div>
            <div class="mt-2 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"><div class="h-full rounded-full bg-orange-400" :style="{ width: `${slot.capacity ? Math.min(100, Number(slot.remaining) / Number(slot.capacity) * 100) : 0}%` }" /></div>
            <div class="mt-1 flex items-center justify-between text-xs text-gray-500"><span>剩 {{ slot.remaining }} / {{ slot.capacity }}</span><NButton v-if="slot.dish_id && Number(slot.remaining) < Number(slot.capacity)" size="tiny" :disabled="busy" @click="restock(slot)">补货</NButton></div>
          </div>
        </div>
      </section>

      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'recipes' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取菜谱…</div>
      <section v-else-if="data" class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h4 class="font-bold">菜品列表 <small class="font-normal text-gray-500">{{ filtered.length }} 道</small></h4>
          <select v-model.number="selectedSlot" class="rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900">
            <option :value="0">按菜品类型自动选槽</option>
            <option v-for="slot in slots" :key="slot.slot_id" :value="Number(slot.slot_id)">{{ slotName(slot) }}</option>
          </select>
        </div>
        <EmptyState v-if="!filtered.length" title="没有匹配的菜品" description="切换菜系或搜索条件后再试" icon="i-carbon-book" />
        <div v-else class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          <article v-for="dish in filtered" :key="dish.dishId" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-sm font-bold">{{ dish.name }}</div>
                <div class="mt-1 text-xs text-gray-500">{{ dish.type }} · {{ dish.cuisineId ? cuisines.find((x: any) => Number(x.cuisine_id) === Number(dish.cuisineId))?.name : '' }} · 经验 {{ dish.exp }}</div>
              </div>
              <span class="shrink-0 text-xs" :class="stateClass(dish)">{{ stateText(dish) }}</span>
            </div>
            <p v-if="dish.description" class="mt-2 line-clamp-2 text-xs text-gray-500">{{ dish.description }}</p>
            <div v-if="dish.cond" class="mt-1 text-[11px] text-gray-400">{{ dish.cond }}</div>
            <div v-if="dish.researchProgress" class="mt-2 text-xs text-amber-600">研发中 · 结束 {{ new Date(Number(dish.researchProgress.endAtMs)).toLocaleString() }}</div>
            <div class="mt-2 flex flex-wrap gap-2">
              <NButton v-if="Number(dish.recipeState) === 1" size="tiny" type="primary" :disabled="busy" @click="research(dish)">研发</NButton>
              <NButton v-if="Number(dish.recipeState) === 4" size="tiny" :disabled="busy" @click="speedUp(dish)">加速</NButton>
              <NButton v-if="Number(dish.recipeState) === 2" size="tiny" :disabled="busy" @click="replaceDish(dish)">上架 / 替换</NButton>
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
