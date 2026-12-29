<script setup lang="ts">
import api from '@/api'
import ActivityHeader from '@/components/activity/ActivityHeader.vue'
import ActivityShell from '@/components/activity/ActivityShell.vue'
import { useAccountStore } from '@/stores/account'
import { useActivityClock } from './useActivityClock'
import { computed, onMounted, ref, watch } from 'vue'

const emit = defineEmits<{ back: [] }>()
const accountStore = useAccountStore()
const { currentAccountId } = accountStore
const { remaining } = useActivityClock()

type Tab = 'snowShop' | 'snowShare' | 'sichuanPass' | 'boomPass'
/**
 * 入口页签：从活动中心点「川蜀纪行」/「爆单计划」进来时要直接落在对应页签，
 * 否则会停在默认的「雪乡兑换」，看起来像点错活动。
 */
const props = withDefaults(defineProps<{ entryTab?: Tab }>(), { entryTab: 'snowShop' })
const tab = ref<Tab>(props.entryTab)
const loading = ref(false)
const busy = ref(false)
const message = ref('')
const error = ref('')
const data = ref<any>(null)

function accountId() {
  return String(currentAccountId || '')
}

function payload(response: any) {
  const body = response?.data
  return body?.data ?? body
}

async function load() {
  if (!accountId()) return
  loading.value = true
  error.value = ''
  try {
    data.value = payload(await api.get('/api/activity-center/winter'))
  } catch (e: any) {
    error.value = e?.response?.data?.error || e?.message || '加载失败'
  } finally {
    loading.value = false
  }
}

async function run(action: () => Promise<any>, successText: string) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  error.value = ''
  try {
    await action()
    message.value = successText
    await load()
  } catch (e: any) {
    error.value = e?.response?.data?.error || e?.message || '操作失败'
  } finally {
    busy.value = false
  }
}

function exchange(goodsId: string) {
  void run(() => api.post('/api/activity-center/snow-village/exchange', { goodsId, count: 1 }), '兑换成功')
}

function claimShare(actionName: 'daily' | 'milestones') {
  void run(() => api.post('/api/activity-center/snow-village/share-reward', { action: actionName }), '领取成功')
}

function claimPass() {
  const path = tab.value === 'boomPass' ? '/api/activity-center/boom-plan/claim' : '/api/activity-center/sichuan-journey/claim'
  void run(() => api.post(path, {}), '战令奖励领取成功')
}

function unlockPass() {
  const cost = currentPass.value?.unlockCost
  if (!cost) return
  const title = currentPass.value?.title || '进阶战令'
  if (!window.confirm(`确认花费 ${cost.count} ${cost.name} 解锁${title}进阶战令？此操作不可撤销。`)) return
  const path = tab.value === 'boomPass' ? '/api/activity-center/boom-plan/unlock' : '/api/activity-center/sichuan-journey/unlock'
  void run(() => api.post(path, { expectedCost: cost.count }), '进阶战令解锁成功')
}

const snow = computed(() => data.value?.snowVillage)
const pass = computed(() => data.value?.sichuanJourney)
const boom = computed(() => data.value?.boomPlan)
const currentPass = computed(() => (tab.value === 'boomPass' ? boom.value : pass.value))
const remainingText = computed(() => remaining(computed(() =>
  tab.value === 'sichuanPass' ? pass.value?.endTime : tab.value === 'boomPass' ? boom.value?.endTime : 1799855999)))

watch(currentAccountId, () => { void load() })
// 从活动中心切换到另一个冬日活动时，组件不会重建，用 props 变化来同步页签。
watch(() => props.entryTab, (next) => {
  if (next && next !== tab.value)
    tab.value = next
})
onMounted(() => { void load() })
</script>

<template>
  <ActivityShell theme="day">
    <div class="activity-center">
      <ActivityHeader
        :title="tab === 'sichuanPass' ? '川蜀纪行' : tab === 'boomPass' ? '爆单计划' : '雪乡围炉'"
        :remaining="remainingText"
        :balance="tab === 'sichuanPass' || tab === 'boomPass' ? '' : snow?.shop?.currencyBalance"
        :currency-name="tab === 'sichuanPass' || tab === 'boomPass' ? '' : '星尘'"
        :loading="loading"
        show-refresh
        @back="emit('back')"
        @refresh="load"
      />
      <div v-if="!currentAccountId" class="activity-state detail-state">
        <strong>请先选择账号</strong><span>活动数据按当前账号加载</span>
      </div>
      <div v-else-if="loading && !data" class="activity-state detail-state">
        <div class="activity-spinner" /><strong>正在加载冬日活动</strong>
      </div>
      <template v-else>
        <div v-if="message || error" class="activity-message" :class="{ success: !!message && !error }" role="status">
          <span>{{ error || message }}</span>
        </div>
        <div class="winter-tabs">
          <button type="button" :class="{ active: tab === 'snowShop' }" @click="tab = 'snowShop'">雪乡兑换</button>
          <button type="button" :class="{ active: tab === 'snowShare' }" @click="tab = 'snowShare'">有福同享</button>
          <button type="button" :class="{ active: tab === 'sichuanPass' }" @click="tab = 'sichuanPass'">川蜀纪行</button>
          <button type="button" :class="{ active: tab === 'boomPass' }" @click="tab = 'boomPass'">爆单计划</button>
        </div>
        <main class="activity-content gameplay-content">
          <section v-if="tab === 'snowShop'" class="winter-section">
            <div class="winter-hint">
              星尘余额：<strong>{{ snow?.shop?.currencyBalance || '0' }}</strong>
              <span v-if="snow?.wish"> · 祈愿券 {{ snow.wish.ticketBalance }}（祈愿抽奖暂不支持自动执行）</span>
            </div>
            <div class="winter-grid">
              <div v-for="g in snow?.shop?.goods || []" :key="g.goodsId" class="winter-card">
                <div class="winter-card-title">{{ g.name }}</div>
                <div class="winter-card-meta">消耗 {{ g.cost.count }} {{ g.cost.name }}</div>
                <button type="button" :disabled="busy || !g.affordable" @click="exchange(g.goodsId)">
                  {{ g.status !== 1 ? '已售罄/未开放' : g.affordable ? '兑换' : '星尘不足' }}
                </button>
              </div>
            </div>
          </section>

          <section v-else-if="tab === 'snowShare'" class="winter-section">
            <div class="winter-hint">
              有福同享：福气值达标档位奖励可自动领取；每日领取好友礼包请通过游戏内分享链接完成。
            </div>
            <div class="winter-actions">
              <button type="button" :disabled="busy || !snow?.shareReward?.canClaimMilestones" @click="claimShare('milestones')">
                {{ snow?.shareReward?.canClaimMilestones ? '领取档位奖励' : '暂无达标档位' }}
              </button>
            </div>
            <div class="winter-grid">
              <div v-for="m in snow?.shareReward?.milestones || []" :key="m.tierId" class="winter-card">
                <div class="winter-card-title">福气值 {{ m.threshold }}</div>
                <div class="winter-card-meta">{{ m.rewards?.map((r: any) => `${r.name} ×${r.count}`).join('、') }}</div>
                <div class="winter-card-state">{{ m.claimed ? '已领取' : m.claimable ? '可领取' : '未达标' }}</div>
              </div>
            </div>
          </section>

          <section v-else class="winter-section">
            <div class="winter-hint">
              <template v-if="currentPass">
                共 {{ currentPass.tiers?.length || 0 }} 级 ·
                <template v-if="currentPass.unlocked">已解锁进阶战令</template>
                <template v-else-if="currentPass.unlockSupported === false">进阶战令需在游戏内解锁</template>
                <template v-else>进阶解锁需 {{ currentPass.unlockCost?.count || '?' }} {{ currentPass.unlockCost?.name || '钻石' }}</template>
              </template>
              <template v-else>该战令数据暂不可用</template>
            </div>
            <div class="winter-actions">
              <button type="button" :disabled="busy || !currentPass?.claimableTiers?.length" @click="claimPass">
                {{ currentPass?.claimableTiers?.length ? `领取 ${currentPass.claimableTiers.length} 个档位奖励` : '暂无可领取奖励' }}
              </button>
              <button v-if="currentPass && !currentPass.unlocked && currentPass.unlockSupported !== false" type="button" :disabled="busy || !currentPass.canUnlock" @click="unlockPass">
                解锁进阶战令
              </button>
            </div>
            <div class="winter-grid">
              <div v-for="t in currentPass?.tiers || []" :key="t.tierId" class="winter-card">
                <div class="winter-card-title">{{ t.tierId }} 级</div>
                <div class="winter-card-meta">{{ t.conditions?.map((c: any) => `${c.type} ${c.current}/${c.target}`).join('、') }}</div>
                <div class="winter-card-meta">{{ t.rewards?.map((r: any) => `${r.name} ×${r.count}`).join('、') }}</div>
                <div class="winter-card-state">{{ t.claimed ? '已领取' : t.claimable ? '可领取' : '未达成' }}</div>
              </div>
            </div>
          </section>
        </main>
      </template>
    </div>
  </ActivityShell>
</template>

<style scoped>
.winter-tabs { display: flex; gap: 8px; margin: 12px 0; }
.winter-tabs button { padding: 8px 16px; border-radius: 8px; border: 1px solid var(--ui-border); background: var(--ui-surface); color: var(--ui-ink); cursor: pointer; }
.winter-tabs button.active { background: var(--ui-primary); color: #fff; border-color: var(--ui-primary); }
.winter-section { display: flex; flex-direction: column; gap: 12px; }
.winter-hint { color: var(--ui-muted); font-size: 13px; }
.winter-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.winter-actions button, .winter-card button { padding: 7px 14px; border-radius: 8px; border: 1px solid var(--ui-primary); background: var(--ui-primary); color: #fff; cursor: pointer; }
.winter-actions button:disabled, .winter-card button:disabled { opacity: 0.45; cursor: not-allowed; }
.winter-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
.winter-card { padding: 12px; border: 1px solid var(--ui-border); border-radius: 10px; background: var(--ui-surface); display: flex; flex-direction: column; gap: 6px; }
.winter-card-title { font-weight: 600; }
.winter-card-meta { font-size: 12px; color: var(--ui-muted); }
.winter-card-state { font-size: 12px; color: var(--ui-primary); }
</style>
