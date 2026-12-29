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
const data = computed(() => pages.value.staff)
const overview = computed(() => data.value?.overview || {})
const employer = computed(() => overview.value.employer_state || {})
const employee = computed(() => overview.value.employee_state || {})
const staffs = computed<any[]>(() => employer.value.staffs || [])
const activeJobs = computed<any[]>(() => employee.value.active || [])
const historyJobs = computed<any[]>(() => employee.value.history || [])
const candidates = computed<any[]>(() => data.value?.candidates || [])
const tierChoices = reactive<Record<string, number>>({})
const jobChoices = reactive<Record<string, number>>({})
const maxStaffs = computed(() => Number(employer.value.max_staffs || 0))
const jobName = (job: any) => ({ 1: '厨师', 2: '服务员', 3: '保安' } as Record<number, string>)[Number(job)] || '员工'
const sourceName = (source: any) => ({ 1: '系统 NPC', 2: '好友', 3: '陌生人', 4: '实习 NPC' } as Record<number, string>)[Number(source)] || '未知来源'
const stateName = (state: any) => ({ 1: '可雇佣', 2: '工作中', 3: '冷却中' } as Record<number, string>)[Number(state)] || '不可雇佣'
const keyOf = (candidate: any) => `${candidate.target?.gid || 0}-${candidate.cfg_id || 0}-${candidate.target?.source || 0}`
function candidateTier(candidate: any) { const key = keyOf(candidate); return tierChoices[key] || Number(candidate.hire_costs?.[0]?.tier_id || 0) }
function candidateJob(candidate: any) { const key = keyOf(candidate); return jobChoices[key] || 1 }

async function load(force = true) { if (currentAccountId.value) await restaurantStore.load(currentAccountId.value, 'staff', force) }
async function run(action: string, input: any, message: string) {
  if (!currentAccountId.value) return
  try { await restaurantStore.operate(currentAccountId.value, action, input); toast.success(message); await load() }
  catch { toast.error(restaurantStore.error || '操作失败') }
}
async function hire(candidate: any) {
  await run('hireStaff', { source: Number(candidate.target?.source) || 1, targetId: Number(candidate.target?.gid), tierId: candidateTier(candidate), job: candidateJob(candidate), cfgId: Number(candidate.cfg_id) }, `已雇佣 ${candidate.target?.name || '员工'}`)
}
async function claimWage(row: any) { await run('claimWage', { employmentIds: [Number(row.employment_id)] }, '已领取工资') }
async function claimReward(row: any) { await run('claimEmploymentReward', { employmentIds: [Number(row.employment_id)] }, '已领取雇佣奖励') }
async function dismiss(staff: any) { if (staff.employment_id) await run('dismissStaff', { employmentId: Number(staff.employment_id) }, '已辞退员工') }
async function changeJob(staff: any, job: number) { if (staff.employment_id) await run('changeStaffJob', { employmentId: Number(staff.employment_id), job }, `已调整为 ${jobName(job)}`) }

watch(currentAccountId, () => { void load() })
onMounted(() => { void load() })
</script>

<template>
  <div class="page-stack personal-panel restaurant-panel">
    <div v-if="!currentAccountId" class="farm-card rounded-2xl p-8"><EmptyState title="请先选择账号" description="在左侧选择账号后查看工作管理" icon="i-carbon-user-avatar" /></div>
    <template v-else>
      <div class="farm-card rounded-2xl p-4 sm:p-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3 class="flex items-center gap-2 text-lg font-bold"><span class="i-carbon-user-multiple text-amber-600" />工作管理</h3><p class="mt-1 text-xs text-gray-500">已雇佣 {{ staffs.length }} / {{ maxStaffs || '-' }}，可雇佣好友、系统员工和实习生；工资/奖励在下方领取。</p></div>
          <NButton size="small" :loading="loadingPage === 'staff'" @click="load()"><span class="i-carbon-renew" />刷新</NButton>
        </div>
      </div>
      <div v-if="error" class="farm-card rounded-2xl p-4 text-sm text-red-600" role="alert">{{ error }}</div>
      <div v-if="loadingPage === 'staff' && !data" class="farm-card rounded-2xl p-8 text-center text-sm text-gray-500"><span class="i-svg-spinners-90-ring-with-bg mr-2 inline-block" />正在读取工作管理…</div>
      <template v-else-if="data">
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">店铺员工</h4>
          <EmptyState v-if="!staffs.length" title="还没有员工" description="从下方人才市场或好友中雇佣员工" icon="i-carbon-user-multiple" />
          <div v-else class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <article v-for="staff in staffs" :key="staff.staff_id || staff.employment_id" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex items-center justify-between gap-2"><strong>{{ staff.profile?.name || `员工 #${staff.staff_id}` }}</strong><span class="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-700">{{ jobName(staff.job) }}</span></div>
              <div class="mt-2 text-xs text-gray-500">{{ (staff.buffs || []).map((buff: any) => buff.name).filter(Boolean).join('、') || '无特殊加成' }}</div>
              <div class="mt-1 text-xs text-gray-500">{{ staff.end_at ? `剩余至 ${new Date(Number(staff.end_at) * 1000).toLocaleString()}` : '长期员工' }}</div>
              <div class="mt-2 flex flex-wrap gap-1">
                <NButton v-if="staff.can_change_job && staff.employment_id" size="tiny" :disabled="busy" @click="changeJob(staff, Number(staff.job) === 1 ? 2 : 1)">换岗</NButton>
                <NButton v-if="staff.employment_id" size="tiny" :disabled="busy" @click="dismiss(staff)">辞退</NButton>
              </div>
            </article>
          </div>
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">我的兼职 <small class="font-normal text-gray-500">{{ activeJobs.length }} 份工作中</small></h4>
          <EmptyState v-if="!activeJobs.length && !historyJobs.length" title="目前没有兼职记录" description="到好友餐厅或人才市场兼职后，会在这里显示工资与奖励" icon="i-carbon-briefcase" />
          <div v-else class="space-y-2">
            <div v-for="row in [...activeJobs, ...historyJobs].slice(0, 20)" :key="row.employment_id" class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-200 p-3 text-sm dark:border-gray-700">
              <div><strong>{{ row.shop?.name || '好友餐厅' }}</strong><span class="ml-2 text-xs text-gray-500">{{ jobName(row.job) }} · 时薪 {{ row.expect_wage || 0 }} · 状态 {{ Number(row.status) === 1 ? '工作中' : Number(row.status) === 2 ? '待领取' : Number(row.status) === 3 ? '已领取' : '未知' }}</span></div>
              <div class="flex gap-2">
                <NButton v-if="Number(row.status) === 2" size="tiny" type="primary" :disabled="busy" @click="claimWage(row)">领取工资</NButton>
                <NButton v-if="Number(row.status) === 2" size="tiny" :disabled="busy" @click="claimReward(row)">领取奖励</NButton>
              </div>
            </div>
          </div>
        </section>
        <section class="farm-card rounded-2xl p-4 sm:p-5">
          <h4 class="mb-3 font-bold">人才市场 / 好友可雇佣</h4>
          <EmptyState v-if="!candidates.length" title="暂无可雇佣候选" description="好友或系统员工进入可雇佣状态后会显示在这里" icon="i-carbon-user-follow" />
          <div v-else class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <article v-for="candidate in candidates" :key="keyOf(candidate)" class="rounded-xl border border-gray-200 p-3 dark:border-gray-700">
              <div class="flex items-center justify-between gap-2"><strong>{{ candidate.target?.name || '候选员工' }}</strong><span class="text-xs" :class="Number(candidate.state) === 1 ? 'text-green-600' : 'text-gray-400'">{{ stateName(candidate.state) }}</span></div>
              <div class="mt-1 text-xs text-gray-500">{{ sourceName(candidate.target?.source) }} · {{ candidate.shop?.name || '无餐厅信息' }} · {{ jobName(candidate.working_job || 1) }}</div>
              <div class="mt-1 text-xs text-gray-500">{{ (candidate.buffs || []).map((buff: any) => `${buff.name}${buff.value ? `+${buff.value}` : ''}`).join('、') || '无特殊加成' }}</div>
              <div class="mt-2 flex flex-wrap items-center gap-2">
                <select v-model.number="tierChoices[keyOf(candidate)]" class="rounded border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900">
                  <option v-for="cost in candidate.hire_costs || []" :key="cost.tier_id" :value="Number(cost.tier_id)">档位 {{ cost.tier_id }} · {{ cost.wage || 0 }} 工资 · {{ cost.hire_sec || 0 }} 秒</option>
                </select>
                <select v-model.number="jobChoices[keyOf(candidate)]" class="rounded border border-gray-300 bg-white px-2 py-1 text-xs dark:border-gray-600 dark:bg-gray-900">
                  <option :value="1">厨师</option><option :value="2">服务员</option><option :value="3">保安</option>
                </select>
                <NButton size="tiny" type="primary" :disabled="busy || Number(candidate.state) !== 1" @click="hire(candidate)">雇佣</NButton>
              </div>
            </article>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.restaurant-panel { display: flex; flex-direction: column; gap: 16px; }
</style>
