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
const data = computed(() => pages.value.study)
const records = computed<any[]>(() => data.value?.records || [])
const friends = computed<any[]>(() => [...(data.value?.friends || [])].sort((a: any, b: any) =>
  Number(!!b.restaurant?.canStudy) - Number(!!a.restaurant?.canStudy)))
const dishes = computed<any[]>(() => data.value?.dishes || [])
const hostLearners = computed<any[]>(() => data.value?.hostLearners?.learners || [])
const candidateHost = ref<any>(null)
const candidates = ref<any[]>([])
const candidateLoading = ref(false)
const candidateError = ref('')
const dishName = (id: any) => dishes.value.find((dish: any) => Number(dish.dishId) === Number(id))?.name || `菜品 #${id}`
const stateName = (state: any) => ({ 1: '偷师中', 2: '已完成', 3: '已结算' } as Record<number, string>)[Number(state)] || '未知状态'

function stateClass(state: any) { return Number(state) === 1 ? 'text-amber-600' : Number(state) === 2 ? 'text-green-600' : 'text-gray-500' }

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'study', force) }
async function run(action: string, input: any, message: string) {
  if (!currentAccountId.value) return
  try { await restaurantStore.operate(currentAccountId.value, action, input); toast.success(message); await load() }
  catch { toast.error(restaurantStore.error || '操作失败') }
}
async function recall(row: any) { await run('recallStudy', { dispatchId: Number(row.dispatch_id) }, '已召回偷师') }
async function payTuition(row: any) { await run('payStudyTuition', { dispatchId: Number(row.dispatch_id) }, '已支付偷师学费') }
async function openCandidates(friend: any) {
  candidateHost.value = friend
  candidates.value = []
  candidateError.value = ''
  if (!currentAccountId.value) return
  candidateLoading.value = true
  try {
    const result = await restaurantStore.operate(currentAccountId.value, 'getStudyCandidates', { hostGid: Number(friend.gid), hostType: 0 })
    candidates.value = result?.candidates || []
    if (!candidates.value.length) toast.info('这位好友当前没有可偷师的菜品')
  }
  catch (cause: any) { candidateError.value = restaurantStore.error || cause?.message || '读取偷师候选失败' }
  finally { candidateLoading.value = false }
}
async function dispatch(candidate: any) {
  if (!candidateHost.value) return
  await run('dispatchStudy', { hostGid: Number(candidateHost.value.gid), dishId: Number(candidate.dish_id), hostType: 0 }, `开始偷师 ${dishName(candidate.dish_id)}`)
  candidateHost.value = null
  candidates.value = []
}
async function mooch(friend: any) { await run('moochDish', { hostGid: Number(friend.gid) }, `已在 ${friend.name} 的餐厅用餐`) }
async function cleanFriend(friend: any) {
  if (!currentAccountId.value) return
  try {
    const view = await restaurantStore.operate(currentAccountId.value, 'getVisitorView', { hostGid: Number(friend.gid), hostType: 0 })
    const trashes = view?.restaurant?.social?.trashes || []
    if (!trashes.length) { toast.info('好友餐厅当前没有垃圾'); return }
    await restaurantStore.operate(currentAccountId.value, 'cleanTrash', { hostGid: Number(friend.gid), trashIds: trashes.map((row: any) => Number(row.trash_id)) })
    toast.success(`已清理 ${trashes.length} 处垃圾`)
    await load()
  }
  catch { toast.error(restaurantStore.error || '清理失败') }
}

watch(currentAccountId, () => { candidateHost.value = null; candidates.value = []; void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看偷师" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-education text-amber-600" />偷师学艺</h3><p class="mt-1 text-xs text-gray-500">到好友餐厅学习新菜品；自动偷师可在餐厅策略中开启。</p></div>
          <NButton size="small" :loading="loadingPage === 'study'" @click="load()"><span class="i-carbon-renew" />刷新</NButton>
        </div>
      </div>
      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'study' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取偷师…</div>
      <template v-else-if="data">
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">我的偷师进度</h4>
          <EmptyState v-if="!records.length" title="当前没有在偷师" description="从下方好友列表选择一位可偷师的好友开始学习" icon="i-carbon-education" />
          <div v-else class="space-y-2">
            <article v-for="row in records" :key="row.dispatch_id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex flex-wrap items-center justify-between gap-2"><div><strong>{{ dishName(row.dish_id) }}</strong><span class="ml-2 text-xs" :class="stateClass(row.state)">{{ stateName(row.state) }}</span></div><span class="text-xs text-gray-500">好友 GID {{ row.host_gid }}</span></div>
              <div class="mt-2 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"><div class="h-full rounded-full bg-amber-500" :style="{ width: `${row.plan_study_sec ? Math.min(100, Number(row.learned_sec) / Number(row.plan_study_sec) * 100) : 0}%` }" /></div>
              <div class="mt-1 flex flex-wrap gap-3 text-xs text-gray-500"><span>进度 {{ row.learned_sec || 0 }} / {{ row.plan_study_sec || 0 }} 秒</span><span>预计熟练度 +{{ row.expected_proficiency || row.gained_proficiency || 0 }}</span><span v-if="row.tuition">学费 {{ row.tuition }}</span></div>
              <div class="mt-2 flex flex-wrap gap-2"><NButton v-if="Number(row.state) === 2" size="tiny" type="primary" :disabled="busy" @click="payTuition(row)">支付学费</NButton><NButton v-if="Number(row.state) === 1 || Number(row.state) === 2" size="tiny" :disabled="busy" @click="recall(row)">召回</NButton></div>
            </article>
          </div>
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">来我餐厅偷师的食客 <small class="font-normal text-gray-500">{{ hostLearners.length }} 人</small></h4>
          <EmptyState v-if="!hostLearners.length" title="暂无好友在学艺" description="好友来你的餐厅偷师后，会在上面显示" icon="i-carbon-user-multiple" />
          <div v-else class="grid gap-2 sm:grid-cols-2">
            <div v-for="learner in hostLearners" :key="learner.learner?.dispatch_id" class="rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700"><strong>{{ learner.learner?.profile?.name || '好友' }}</strong><span class="ml-2 text-xs text-gray-500">{{ dishName(learner.learner?.dish_id) }}</span><div class="mt-1 text-xs text-gray-500">进度 {{ learner.learner?.learned_sec || 0 }} / {{ learner.learner?.plan_study_sec || 0 }} 秒 · 可收学费 {{ learner.payable_tuition?.count || 0 }}</div></div>
          </div>
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">好友餐厅</h4>
          <EmptyState v-if="!friends.length" title="没有可用的好友餐厅" description="添加好友并在游戏中解锁餐厅后，会出现在这里" icon="i-carbon-user-multiple" />
          <div v-else class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <article v-for="friend in friends" :key="friend.gid" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex items-center gap-2"><strong>{{ friend.remark || friend.name }}</strong><span class="text-xs text-gray-500">Lv.{{ friend.restaurant.level }} · {{ friend.restaurant.name }}</span></div>
              <div class="mt-1 text-xs text-gray-500"><span :class="friend.restaurant.canStudy ? 'font-semibold text-emerald-600' : ''">可偷师：{{ friend.restaurant.canStudy ? '是' : '否' }}</span> · 空位 {{ friend.restaurant.receptionFree || 0 }} · 可蹭饭：{{ friend.restaurant.canMooch ? '是' : '否' }}</div>
              <div class="mt-2 flex flex-wrap gap-2"><NButton size="tiny" type="primary" :disabled="busy || !friend.restaurant.canStudy" @click="openCandidates(friend)">查看可学菜品</NButton><NButton size="tiny" :disabled="busy || !friend.restaurant.canMooch" @click="mooch(friend)">蹭饭</NButton><NButton size="tiny" :disabled="busy || !friend.restaurant.canCleanTrash" @click="cleanFriend(friend)">清垃圾</NButton></div>
            </article>
          </div>
        </section>
        <section v-if="candidateHost" class="farm-card rounded-2xl p-4 sm:p-5">
          <div class="mb-3 flex items-center justify-between gap-2"><h4 class="font-bold">{{ candidateHost.name }} 的可学菜品</h4><NButton size="tiny" @click="candidateHost = null">关闭</NButton></div>
          <p v-if="candidateError" class="text-sm text-red-600">{{ candidateError }}</p>
          <p v-if="candidateLoading" class="text-sm text-gray-500">正在读取…</p>
          <EmptyState v-else-if="!candidates.length && !candidateError" title="暂无可偷师菜品" description="该好友当前没有可学习的新菜" icon="i-carbon-education" />
          <div v-else class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <article v-for="candidate in candidates" :key="candidate.dish_id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700"><div class="flex items-center justify-between gap-2"><strong>{{ dishName(candidate.dish_id) }}</strong><span class="text-xs text-gray-500">{{ candidate.total_proficiency || 0 }} / {{ candidate.proficiency_cap || 0 }}</span></div><div class="mt-1 text-xs text-gray-500">预计 +{{ candidate.preview?.expected_proficiency || 0 }} · 耗时 {{ candidate.preview?.plan_study_sec || 0 }} 秒 · 学费 {{ candidate.preview?.max_tuition?.count || 0 }}</div><div class="mt-2"><NButton size="tiny" type="primary" :disabled="busy" @click="dispatch(candidate)">开始偷师</NButton></div></article>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
