<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed, onMounted, watch } from 'vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useRestaurantStore } from '@/stores/restaurant'
import { useToastStore } from '@/stores/toast'

const accountStore = useAccountStore()
const restaurantStore = useRestaurantStore()
const toast = useToastStore()
const { currentAccountId } = storeToRefs(accountStore)
const { pages, loadingPage, busy, error } = storeToRefs(restaurantStore)
const data = computed(() => pages.value.tasks)
const growthTasks = computed<any[]>(() => data.value?.growthTasks || [])
const dailyTasks = computed<any[]>(() => data.value?.dailyTasks || [])
const otherTasks = computed<any[]>(() => data.value?.otherTasks || [])
const allTasks = computed(() => [...growthTasks.value, ...dailyTasks.value, ...otherTasks.value])
const claimableCount = computed(() => allTasks.value.filter(claimable).length)

function claimable(task: any) {
  return !!task.is_unlocked && !task.is_claimed && Number(task.total_progress) > 0 && Number(task.progress) >= Number(task.total_progress)
}
function taskState(task: any) {
  if (task.is_claimed) return '已领取'
  if (!task.is_unlocked) return '未解锁'
  return claimable(task) ? '可领取' : '进行中'
}
function rewardText(task: any) { return (task.rewards || []).map((reward: any) => `${reward.name || `物品 #${reward.id}`}×${reward.count}`).join('、') || '无' }
function shareText(task: any) { return Number(task.share_multiple) > 1 ? `分享 ${task.share_multiple} 倍奖励` : '' }

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'tasks', force) }
async function claimAll() {
  if (!currentAccountId.value) return
  try { const n = await restaurantStore.operate(currentAccountId.value, 'claimTasks', {}); toast.success(Number(n) ? `已领取 ${n} 个任务奖励` : '没有可领取的任务奖励'); await load() }
  catch { toast.error(restaurantStore.error || '领取任务奖励失败') }
}
async function claimOne(task: any) {
  if (!currentAccountId.value) return
  try { await restaurantStore.operate(currentAccountId.value, 'claimTask', { taskId: Number(task.id), doShared: Number(task.share_multiple) > 1 }); toast.success(`已领取：${task.desc || task.id}`); await load() }
  catch { toast.error(restaurantStore.error || '领取任务奖励失败') }
}

watch(currentAccountId, () => { void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看餐厅任务" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-task text-amber-600" />餐厅任务</h3><p class="mt-1 text-xs text-gray-500">成长任务与每日任务；可领取 {{ claimableCount }} 项，自动领取可在餐厅策略中开关。</p></div>
          <div class="flex gap-2"><NButton size="small" :loading="loadingPage === 'tasks'" @click="load()"><span class="i-carbon-renew" />刷新</NButton><NButton size="small" type="primary" :disabled="busy || !claimableCount" @click="claimAll">一键领取全部</NButton></div>
        </div>
      </div>
      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'tasks' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取任务…</div>
      <EmptyState v-else-if="data && !allTasks.length" title="当前没有餐厅任务" description="餐厅成长任务或每日任务开放后会显示在这里" icon="i-carbon-task" />
      <template v-else-if="data">
        <section v-if="growthTasks.length" class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">成长任务</h4>
          <div class="space-y-2">
            <article v-for="task in growthTasks" :key="task.id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex flex-wrap items-center justify-between gap-2"><strong>{{ task.desc || `任务 #${task.id}` }}</strong><span class="text-xs" :class="claimable(task) ? 'text-green-600' : 'text-gray-500'">{{ taskState(task) }}<template v-if="shareText(task)"> · {{ shareText(task) }}</template></span></div>
              <div class="mt-2 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"><div class="h-full rounded-full bg-amber-500" :style="{ width: `${task.total_progress ? Math.min(100, Number(task.progress) / Number(task.total_progress) * 100) : 0}%` }" /></div>
              <div class="mt-1 text-xs text-gray-500">{{ task.progress || 0 }} / {{ task.total_progress || 0 }} · 奖励 {{ rewardText(task) }}</div>
              <div class="mt-2"><NButton v-if="claimable(task)" size="tiny" type="primary" :disabled="busy" @click="claimOne(task)">领取</NButton></div>
            </article>
          </div>
        </section>
        <section v-if="dailyTasks.length" class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">每日任务</h4>
          <div class="space-y-2">
            <article v-for="task in dailyTasks" :key="task.id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex flex-wrap items-center justify-between gap-2"><strong>{{ task.desc || `任务 #${task.id}` }}</strong><span class="text-xs" :class="claimable(task) ? 'text-green-600' : 'text-gray-500'">{{ taskState(task) }}<template v-if="shareText(task)"> · {{ shareText(task) }}</template></span></div>
              <div class="mt-2 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"><div class="h-full rounded-full bg-amber-500" :style="{ width: `${task.total_progress ? Math.min(100, Number(task.progress) / Number(task.total_progress) * 100) : 0}%` }" /></div>
              <div class="mt-1 text-xs text-gray-500">{{ task.progress || 0 }} / {{ task.total_progress || 0 }} · 奖励 {{ rewardText(task) }}</div>
              <div class="mt-2"><NButton v-if="claimable(task)" size="tiny" type="primary" :disabled="busy" @click="claimOne(task)">领取</NButton></div>
            </article>
          </div>
        </section>
        <section v-if="otherTasks.length" class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">其他任务</h4>
          <div class="grid gap-2 sm:grid-cols-2">
            <article v-for="task in otherTasks" :key="task.id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700"><div class="flex items-center justify-between gap-2"><strong>{{ task.desc || `任务 #${task.id}` }}</strong><span class="text-xs text-gray-500">{{ taskState(task) }}</span></div><div class="mt-1 text-xs text-gray-500">{{ task.progress || 0 }} / {{ task.total_progress || 0 }} · {{ rewardText(task) }}</div><div class="mt-2"><NButton v-if="claimable(task)" size="tiny" type="primary" :disabled="busy" @click="claimOne(task)">领取</NButton></div></article>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
