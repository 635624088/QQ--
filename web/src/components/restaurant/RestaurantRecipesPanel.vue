<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { NCard } from 'naive-ui/es/card'
import { NModal } from 'naive-ui/es/modal'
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
const trialOpen = ref(false)
const trialDish = ref<any>(null)
const trialPicked = ref<number[]>([])
const trialResult = ref<any>(null)
const ingredients = computed<any[]>(() => data.value?.ingredients || [])
const ingredientById = computed(() => {
  const map = new Map<number, any>()
  for (const row of ingredients.value) map.set(Number(row.ingredient_id), row)
  return map
})
const ingredientName = (id: number) => ingredientById.value.get(Number(id))?.name || `食材 #${id}`
const ingredientImage = (id: number) => String(ingredientById.value.get(Number(id))?.image || '')
const ingredientIcon = (id: number) => {
  const name = String(ingredientById.value.get(Number(id))?.name || '')
  if (/肉|猪|牛|羊|鸡|鸭|鱼|虾|蟹|蛋|排骨/.test(name)) return '🥩'
  if (/米|面|粉|麦|稻/.test(name)) return '🍚'
  if (/椒|姜|蒜|葱|盐|糖|油|酱|醋|茶|酒|香料/.test(name)) return '🧂'
  return '🥬'
}
const trialCandidates = computed<number[]>(() => trialDish.value?.candidateIngredients || [])
const trialNeed = computed(() => Number(trialDish.value?.ingredientCount || 0))
const trialProgress = computed<any>(() => trialDish.value?.trialProgress || null)
const trialSlots = computed<any[]>(() => trialResult.value?.slots || [])

const filtered = computed(() => dishes.value.filter((dish) => {
  if (activeType.value !== '全部' && dish.type !== activeType.value) return false
  if (activeCuisine.value && Number(dish.cuisineId) !== activeCuisine.value) return false
  if (keyword.value && !`${dish.name} ${dish.dishId}`.includes(keyword.value.trim())) return false
  return true
}))
const slots = computed(() => [...mainSlots.value, ...sideSlots.value])
const stateText = (dish: any) => {
  // 配餐不靠试配/研发解锁，服务端 recipe_state 恒为 0；后端已按餐厅等级换算为 levelUnlocked。
  if (dish.levelUnlocked !== undefined) return dish.levelUnlocked ? '已解锁' : '等级不足'
  // 主餐 recipe_state 语义（服务端下发，2026-12-31 实测校准）：
  //   0 = 未解锁（等级不够或不属于当前选中菜系）→ 试配必被拒 1054204/1054203
  //   1 = 已解锁可研发（需先试配成功解锁配方）→ 唯一能试配/研发的状态
  //   2 = 已掌握  3 = 等级不足  4 = 研发中
  const state = Number(dish.recipeState)
  if (state === 0) return '未解锁'
  return ['未知', '可研发', '已掌握', '等级不足', '研发中'][state] || '未知'
}
const stateClass = (dish: any) => {
  if (dish.levelUnlocked !== undefined) return dish.levelUnlocked ? 'text-green-600' : 'text-gray-400'
  const state = Number(dish.recipeState)
  if (state === 0) return 'text-gray-400'
  return state === 2 ? 'text-green-600' : state === 4 ? 'text-amber-600' : state === 1 ? 'text-blue-600' : 'text-gray-400'
}
// 只有服务端标记「可研发」（recipe_state === 1）的菜才能试配/研发。
// 未解锁（state=0）或等级不足（state=3）时点试配必然被服务端拒绝。
const unlocked = (dish: any) => Number(dish.recipeState) === 1
const canReplace = (dish: any) => Number(dish.recipeState) === 2 || dish.levelUnlocked === true
const hintText = (dish: any) => {
  if (dish.levelUnlocked !== undefined) {
    return dish.levelUnlocked ? '可直接上架到配餐槽' : `餐厅等级达到 ${dish.requiredLevel || '?'} 级后解锁`
  }
  return Number(dish.recipeState) === 3 ? '等级不足，升级餐厅后可试配' : '达到解锁条件（等级/菜系）后可试配'
}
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
async function research(dish: any) {
  if (!currentAccountId.value) return
  try {
    await restaurantStore.operate(currentAccountId.value, 'researchRecipe', { dishId: dish.dishId })
    toast.success(`开始研发 ${dish.name}`)
    await load()
  }
  catch {
    const err = String(restaurantStore.error || '')
    if (err.includes('1054208') || err.includes('试配成功')) {
      toast.warning(`${dish.name} 还未试配成功，请先在试配窗口猜中配方`)
      openTrial(dish)
    }
    else { toast.error(restaurantStore.error || '操作失败') }
  }
}
function openTrial(dish: any) {
  trialDish.value = dish
  trialPicked.value = []
  trialResult.value = null
  trialOpen.value = true
}
function toggleIngredient(id: number) {
  const key = Number(id)
  const idx = trialPicked.value.indexOf(key)
  if (idx >= 0) trialPicked.value.splice(idx, 1)
  else if (trialPicked.value.length < trialNeed.value) trialPicked.value.push(key)
}
async function submitTrial() {
  if (!currentAccountId.value || !trialDish.value || trialPicked.value.length !== trialNeed.value) return
  try {
    const reply = await restaurantStore.operate(currentAccountId.value, 'trialRecipe', {
      dishId: trialDish.value.dishId,
      ingredientIds: trialPicked.value,
    })
    const raw = reply || {}
    const progress = raw.trialProgress || raw.trial_progress || null
    trialResult.value = {
      matched: !!raw.matched,
      slots: (raw.slots || []).map((slot: any) => ({
        ingredientId: Number(slot.ingredientId ?? slot.ingredient_id),
        match: !!slot.match,
      })),
      trialProgress: progress ? {
        failCount: Number(progress.failCount ?? progress.fail_count ?? 0),
        canReveal: !!(progress.canReveal ?? progress.can_reveal),
        ingredientIds: (progress.ingredientIds ?? progress.ingredient_ids ?? []).map((x: any) => Number(x)),
      } : null,
    }
    if (raw.matched) {
      toast.success(`试配成功：${trialDish.value.name}，现在可以研发了`)
      await load()
      const dishId = Number(trialDish.value.dishId)
      trialDish.value = dishes.value.find((x: any) => Number(x.dishId) === dishId) || trialDish.value
    } else {
      toast.info('试配未匹配，请根据槽位反馈调整食材')
    }
  } catch { toast.error(restaurantStore.error || '试配失败') }
}
async function revealTrial() {
  if (!currentAccountId.value || !trialDish.value) return
  try {
    const reply = await restaurantStore.operate(currentAccountId.value, 'revealRecipe', { dishId: trialDish.value.dishId })
    const ids = (reply?.ingredientIds ?? reply?.ingredient_ids ?? []).map((x: any) => Number(x)).filter(Boolean)
    if (ids.length) {
      trialPicked.value = ids.slice(0, trialNeed.value || ids.length)
      toast.success('已揭示配方，确认食材后提交试配')
    } else toast.info('暂无可揭示的配方提示')
  } catch { toast.error(restaurantStore.error || '查看配方提示失败') }
}
async function trialAndResearch() {
  const dish = trialDish.value
  trialOpen.value = false
  if (dish) await research(dish)
}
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
            <h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-book text-amber-600" />菜谱 <small class="text-sm text-gray-500 font-normal">{{ data?.cuisine?.name || '未选菜系' }} · 餐厅等级 {{ data?.restaurantLevel || '?' }} · 已掌握/解锁 {{ dishes.filter((dish: any) => Number(dish.recipeState) === 2).length }} 道</small></h3>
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
              <NButton v-if="unlocked(dish) && Number(dish.ingredientCount) > 0" size="tiny" :disabled="busy" @click="openTrial(dish)">试配</NButton>
              <NButton v-if="Number(dish.recipeState) === 1" size="tiny" type="primary" :disabled="busy" @click="research(dish)">研发</NButton>
              <NButton v-if="Number(dish.recipeState) === 4" size="tiny" :disabled="busy" @click="speedUp(dish)">加速</NButton>
              <NButton v-if="canReplace(dish)" size="tiny" :disabled="busy" @click="replaceDish(dish)">上架 / 替换</NButton>
              <span v-else class="self-center text-[11px] text-gray-400">{{ hintText(dish) }}</span>
            </div>
          </article>
        </div>
      </section>
    </template>
    <NModal :show="trialOpen" :mask-closable="!busy" :close-on-esc="!busy" @update:show="value => !value && !busy && (trialOpen = false)">
      <NCard class="max-h-[85vh] w-[min(680px,92vw)] overflow-y-auto" :title="trialDish ? `试配配方 · ${trialDish.name}` : '试配配方'" :bordered="false" :closable="!busy">
        <div v-if="trialDish" class="space-y-3">
          <div class="rounded-xl bg-amber-50 p-3 text-sm dark:bg-amber-950/40">
            <div class="font-bold">{{ trialDish.name }} <small class="text-xs font-normal text-gray-500">#{{ trialDish.dishId }}</small></div>
            <p class="mt-1 text-xs text-gray-600 dark:text-gray-300">根据菜名与描述，从候选食材中选出 {{ trialNeed }} 种食材试配；试配成功后即可研发。</p>
            <p v-if="trialDish.description" class="mt-1 text-xs text-gray-500">{{ trialDish.description }}</p>
            <div v-if="trialProgress" class="mt-2 text-xs text-gray-500">
              已试配失败 {{ trialProgress.failCount }} 次
              <span v-if="trialProgress.canReveal" class="ml-2 text-amber-600">· 可查看配方提示</span>
              <span v-if="trialProgress.ingredientIds && trialProgress.ingredientIds.length"> · 线索食材：{{ trialProgress.ingredientIds.map(ingredientName).join('、') }}</span>
            </div>
          </div>
          <div>
            <div class="mb-2 flex items-center justify-between text-xs text-gray-500">
              <span>候选食材（已选 {{ trialPicked.length }} / {{ trialNeed }}）</span>
              <span v-if="trialDish.hintCost">提示花费 {{ trialDish.hintCost }}</span>
            </div>
            <div class="grid grid-cols-3 gap-2 sm:grid-cols-5">
              <button v-for="id in trialCandidates" :key="id" type="button" class="flex flex-col items-center gap-1 rounded-xl border p-2 text-center text-xs transition" :class="trialPicked.includes(Number(id)) ? 'border-amber-500 bg-amber-500 text-white shadow-sm' : 'border-gray-200 bg-white hover:border-amber-300 dark:border-gray-700 dark:bg-gray-900'" @click="toggleIngredient(Number(id))">
                <span class="flex h-10 w-10 items-center justify-center overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-800">
                  <img v-if="ingredientImage(Number(id))" :src="ingredientImage(Number(id))" :alt="ingredientName(Number(id))" class="h-full w-full object-contain">
                  <span v-else class="text-xl">{{ ingredientIcon(Number(id)) }}</span>
                </span>
                <span class="w-full truncate">{{ ingredientName(Number(id)) }}</span>
              </button>
            </div>
          </div>
          <div v-if="trialSlots.length" class="rounded-xl border border-gray-200 p-3 text-xs dark:border-gray-700">
            <div class="mb-2 font-bold">本次试配反馈：{{ trialResult?.matched ? '全部匹配，试配成功！' : '尚未完全匹配，再试一次' }}</div>
            <div class="flex flex-wrap gap-2">
              <span v-for="(slot, i) in trialSlots" :key="i" class="rounded-full px-2 py-1" :class="slot.match ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'">
                {{ ingredientName(slot.ingredientId) }} {{ slot.match ? '✓' : '✗' }}
              </span>
            </div>
            <div v-if="trialResult?.trialProgress?.canReveal" class="mt-2 text-amber-600">失败次数已达提示条件，可点击「查看配方提示」。</div>
          </div>
          <div class="flex flex-wrap justify-end gap-2 pt-1">
            <NButton v-if="trialProgress?.canReveal || trialResult?.trialProgress?.canReveal" size="small" :disabled="busy" @click="revealTrial">查看配方提示</NButton>
            <NButton size="small" :disabled="busy" @click="trialOpen = false">关闭</NButton>
            <NButton v-if="trialResult?.matched" size="small" type="primary" :disabled="busy" @click="trialAndResearch">立即研发</NButton>
            <NButton v-else size="small" type="primary" :disabled="busy || trialPicked.length !== trialNeed" @click="submitTrial">提交试配</NButton>
          </div>
        </div>
      </NCard>
    </NModal>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
