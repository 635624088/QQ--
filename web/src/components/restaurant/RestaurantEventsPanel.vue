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
const data = computed(() => pages.value.events)
const events = computed<any[]>(() => data.value?.events || [])
const growthFunds = computed<any[]>(() => data.value?.growthFunds || [])
const inviteEvents = computed<any[]>(() => data.value?.inviteEvents || [])
const taskName = (status: any) => ({ 1: '进行中', 2: '可领取', 3: '可领取', 4: '未解锁' } as Record<number, string>)[Number(status)] || '未知'
const tierName = (status: any) => ({ 1: '未达成', 2: '可领取', 3: '已领取' } as Record<number, string>)[Number(status)] || '未知'
const formatTime = (seconds: any) => { const n = Number(seconds || 0); return n ? new Date(n * 1000).toLocaleString() : '长期' }

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'events', force) }
async function claimAll() {
  if (!currentAccountId.value) return
  try {
    const n = await restaurantStore.claimEvents(currentAccountId.value)
    toast.success(n ? `已领取 ${n} 项奖励` : '当前没有可领取的奖励')
    await load()
  }
  catch { toast.error(restaurantStore.error || '领取失败') }
}

watch(currentAccountId, () => { void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看餐厅活动" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-gift text-amber-600" />餐厅限时活动</h3><p class="mt-1 text-xs text-gray-500">开业大吉等餐厅任务活动；自动领取可在餐厅策略中开关。</p></div>
          <div class="flex gap-2"><NButton size="small" :loading="loadingPage === 'events'" @click="load()"><span class="i-carbon-renew" />刷新</NButton><NButton size="small" type="primary" :disabled="busy" @click="claimAll">一键领取全部</NButton></div>
        </div>
      </div>
      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'events' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取活动…</div>
      <EmptyState v-else-if="data && !events.length && !growthFunds.length && !inviteEvents.length" title="当前没有餐厅限时活动" description="活动开放后会自动出现在这里" icon="i-carbon-gift" />
      <template v-else-if="data">
        <section v-for="gift in inviteEvents" :key="`invite-${gift.id}`" class="farm-card rounded-2xl p-4 sm:p-5">
          <div class="flex flex-wrap items-baseline justify-between gap-2"><h4 class="text-base font-bold">{{ gift.name || `餐厅相聚 #${gift.id}` }} <small class="font-normal text-gray-500">餐厅相聚</small></h4><span class="text-xs text-gray-500">{{ formatTime(gift.beginTime) }} - {{ formatTime(gift.endTime) }} · 有效邀请 {{ gift.validInvites || 0 }}</span></div>
          <div v-if="!gift.tiers?.length" class="mt-3 text-xs text-gray-500">没有邀请奖励档位</div>
          <div v-else class="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <div v-for="tier in gift.tiers" :key="tier.tierId" class="rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700"><div class="flex items-center justify-between gap-2"><strong>邀请 {{ tier.requiredInvites }} 人</strong><span class="text-xs" :class="tier.claimable ? 'text-green-600' : 'text-gray-500'">{{ tier.claimable ? '可领取' : Number(tier.status) === 2 ? '已领取' : '进行中' }}</span></div><div class="mt-1 text-xs text-gray-500">进度 {{ tier.progress || 0 }} / {{ tier.requiredInvites || 0 }} · {{ (tier.rewards || []).map((x: any) => `${x.name}×${x.count}`).join('、') || '-' }}</div></div>
          </div>
        </section>
        <section v-for="fund in growthFunds" :key="`fund-${fund.id}`" class="farm-card rounded-2xl p-4 sm:p-5">
          <div class="flex flex-wrap items-baseline justify-between gap-2"><h4 class="text-base font-bold">{{ fund.name || `成长基金 #${fund.id}` }} <small class="font-normal text-gray-500">爆单计划 / 成长基金</small></h4><span class="text-xs text-gray-500">{{ formatTime(fund.beginTime) }} - {{ formatTime(fund.endTime) }} · {{ fund.unlocked ? '已解锁' : '未解锁' }}</span></div>
          <div v-if="!fund.tiers?.length" class="mt-3 text-xs text-gray-500">没有成长基金档位</div>
          <div v-else class="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <div v-for="tier in fund.tiers" :key="tier.tierId" class="rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700"><div class="flex items-center justify-between gap-2"><strong>档位 {{ tier.tierId }}</strong><span class="text-xs" :class="tier.claimable ? 'text-green-600' : 'text-gray-500'">{{ tier.claimable ? '可领取' : tier.state === 3 ? '已领取' : '未达成' }}</span></div><div class="mt-1 text-xs text-gray-500">免费：{{ (tier.freeRewards || []).map((x: any) => `${x.name}×${x.count}`).join('、') || '-' }}</div><div class="text-xs text-gray-500">进阶：{{ (tier.rewards || []).map((x: any) => `${x.name}×${x.count}`).join('、') || '-' }}</div></div>
          </div>
        </section>
        <section v-for="event in events" :key="event.id" class="farm-card rounded-2xl p-4 sm:p-5">
          <div class="flex flex-wrap items-baseline justify-between gap-2"><h4 class="text-base font-bold">{{ event.name || `餐厅活动 #${event.id}` }} <small class="font-normal text-gray-500">ID {{ event.id }}</small></h4><span class="text-xs text-gray-500">{{ formatTime(event.beginTime) }} - {{ formatTime(event.endTime) }} · 任务积分 {{ event.tierPoints || 0 }}</span></div>
          <div class="mt-4 grid gap-4 lg:grid-cols-2">
            <div>
              <h5 class="mb-2 text-sm font-bold">任务</h5>
              <div v-if="!event.tasks?.length" class="text-xs text-gray-500">没有任务</div>
              <div v-else class="space-y-2">
                <div v-for="task in event.tasks" :key="task.taskId" class="rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700">
                  <div class="flex items-start justify-between gap-2"><span>{{ task.desc }}</span><span class="shrink-0 text-xs" :class="Number(task.status) === 2 || Number(task.status) === 3 ? 'text-green-600' : 'text-gray-500'">{{ taskName(task.status) }}</span></div>
                  <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700"><div class="h-full rounded-full bg-amber-500" :style="{ width: `${task.target ? Math.min(100, Number(task.progress) / Number(task.target) * 100) : 0}%` }" /></div>
                  <div class="mt-1 text-xs text-gray-500">{{ task.progress || 0 }} / {{ task.target || 0 }} · 奖励 {{ (task.rewards || []).map((reward: any) => `${reward.name}×${reward.count}`).join('、') || '-' }}</div>
                </div>
              </div>
            </div>
            <div>
              <h5 class="mb-2 text-sm font-bold">累计奖励</h5>
              <div v-if="!event.tiers?.length" class="text-xs text-gray-500">没有档位奖励</div>
              <div v-else class="grid gap-2 sm:grid-cols-2">
                <div v-for="tier in event.tiers" :key="tier.tierId" class="rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700">
                  <div class="flex items-center justify-between gap-2"><strong>{{ tier.threshold }} 积分</strong><span class="text-xs" :class="Number(tier.status) === 2 ? 'text-green-600' : 'text-gray-500'">{{ tierName(tier.status) }}</span></div>
                  <div class="mt-1 text-xs text-gray-500">{{ (tier.rewards || []).map((reward: any) => `${reward.name}×${reward.count}`).join('、') || '-' }}</div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
