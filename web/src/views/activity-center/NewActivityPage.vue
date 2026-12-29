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

type Tab = 'reunion' | 'newcomer' | 'opening'

/**
 * 入口页签：从活动中心点「餐厅相聚」「新手红包」「开业大吉」进来时，
 * 要直接落到对应页签，否则会停在默认的餐厅相聚。
 */
const props = withDefaults(defineProps<{ entryTab?: Tab }>(), { entryTab: 'reunion' })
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
    data.value = payload(await api.get('/api/activity-center/new-activities'))
  } catch (e: any) {
    error.value = e?.response?.data?.error || e?.message || '加载失败'
  } finally {
    loading.value = false
  }
}

async function refreshReunion() {
  if (busy.value) return
  busy.value = true
  message.value = ''
  error.value = ''
  try {
    const reunion = payload(await api.post('/api/activity-center/restaurant-reunion/refresh', {}))
    if (data.value && reunion)
      data.value = { ...data.value, reunion }
    message.value = '餐厅相聚进度已刷新'
  } catch (e: any) {
    error.value = e?.response?.data?.error || e?.message || '刷新失败'
  } finally {
    busy.value = false
  }
}

const reunion = computed(() => data.value?.reunion)
const newcomer = computed(() => data.value?.newcomer)
const opening = computed(() => data.value?.opening)

const current = computed(() => {
  if (tab.value === 'newcomer') return newcomer.value
  if (tab.value === 'opening') return opening.value
  return reunion.value
})

const title = computed(() => {
  if (tab.value === 'newcomer') return '新手红包'
  if (tab.value === 'opening') return '开业大吉'
  return '餐厅相聚'
})

const remainingText = computed(() => remaining(computed(() => current.value?.endTime)))

watch(currentAccountId, () => { void load() })
// 从活动中心切换到另一个新活动时，组件不会重建，用 props 变化来同步页签。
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
        :title="title"
        :remaining="remainingText"
        :loading="loading"
        show-refresh
        @back="emit('back')"
        @refresh="load"
      />
      <div v-if="!currentAccountId" class="activity-state detail-state">
        <strong>请先选择账号</strong><span>活动数据按当前账号加载</span>
      </div>
      <div v-else-if="loading && !data" class="activity-state detail-state">
        <div class="activity-spinner" /><strong>正在加载新活动</strong>
      </div>
      <template v-else>
        <div v-if="message || error" class="activity-message" :class="{ success: !!message && !error }" role="status">
          <span>{{ error || message }}</span>
        </div>
        <div class="newact-tabs">
          <button type="button" :class="{ active: tab === 'reunion' }" @click="tab = 'reunion'">餐厅相聚</button>
          <button type="button" :class="{ active: tab === 'newcomer' }" @click="tab = 'newcomer'">新手红包</button>
          <button type="button" :class="{ active: tab === 'opening' }" @click="tab = 'opening'">开业大吉</button>
        </div>
        <main class="activity-content gameplay-content">
          <!-- 餐厅相聚：只读展示奖励档位 + 全服进度 -->
          <section v-if="tab === 'reunion'" class="newact-section">
            <div class="newact-hint">
              <template v-if="reunion">
                共 {{ reunion.tiers?.length || 0 }} 个档位。
                <span v-if="reunion.claimNote"> {{ reunion.claimNote }}</span>
              </template>
              <template v-else>该活动数据暂不可用</template>
            </div>
            <div class="newact-actions">
              <button type="button" :disabled="busy" @click="refreshReunion">
                {{ busy ? '刷新中…' : '刷新进度' }}
              </button>
            </div>
            <div class="newact-grid">
              <div v-for="(t, index) in reunion?.tiers || []" :key="`${t.restaurantId}-${t.seq}-${index}`" class="newact-card">
                <div class="newact-card-title">
                  {{ t.isGlobal ? `全服进度档 ${t.seq}` : `档位 ${t.seq}` }}
                </div>
                <div class="newact-card-meta">
                  奖励：{{ t.reward?.name || `物品 #${t.reward?.id}` }} ×{{ t.reward?.count || 0 }}
                </div>
                <div v-if="t.isGlobal" class="newact-card-meta">
                  全服目标 {{ t.globalTarget }} · 持续 {{ Math.round((t.globalDuration || 0) / 3600) }} 小时
                </div>
                <div v-else class="newact-card-meta">餐厅编号 {{ t.restaurantId }}</div>
                <div class="newact-card-state">需在游戏内完成</div>
              </div>
            </div>
          </section>

          <!-- 新手红包 / 开业大吉：只读展示成就与阶梯档位 -->
          <section v-else class="newact-section">
            <div class="newact-hint">
              <template v-if="current">
                {{ current.note }}
                <template v-if="current.ladders?.length"> 阶梯奖励 {{ current.ladders.length }} 档。</template>
                <template v-if="current.achievements?.length"> 成就条件 {{ current.achievements.length }} 项。</template>
              </template>
              <template v-else>该活动数据暂不可用</template>
            </div>
            <div v-if="current?.ladders?.length" class="newact-grid">
              <div v-for="t in current.ladders" :key="`ladder-${t.tierId}`" class="newact-card">
                <div class="newact-card-title">阶梯 {{ t.tierId }}</div>
                <div class="newact-card-meta">达标 {{ t.threshold }}</div>
                <div class="newact-card-meta">
                  奖励：{{ t.reward?.name || `物品 #${t.reward?.id}` }} ×{{ t.reward?.count || 0 }}
                </div>
                <div class="newact-card-state">进度以游戏内为准</div>
              </div>
            </div>
            <div v-if="current?.achievements?.length" class="newact-grid">
              <div v-for="t in current.achievements" :key="`ach-${t.tierId}`" class="newact-card">
                <div class="newact-card-title">
                  {{ t.conditionText || `条件 ${t.conditionType}` }}
                </div>
                <div class="newact-card-meta">阈值 {{ t.conditionValue }}</div>
                <div class="newact-card-meta">
                  奖励：{{ t.reward?.name || `物品 #${t.reward?.id}` }} ×{{ t.reward?.count || 0 }}
                </div>
                <div class="newact-card-state">进度以游戏内为准</div>
              </div>
            </div>
          </section>
        </main>
      </template>
    </div>
  </ActivityShell>
</template>

<style scoped>
.newact-tabs { display: flex; gap: 8px; margin: 12px 0; }
.newact-tabs button { padding: 8px 16px; border-radius: 8px; border: 1px solid var(--ui-border); background: var(--ui-surface); color: var(--ui-ink); cursor: pointer; }
.newact-tabs button.active { background: var(--ui-primary); color: #fff; border-color: var(--ui-primary); }
.newact-section { display: flex; flex-direction: column; gap: 12px; }
.newact-hint { color: var(--ui-muted); font-size: 13px; }
.newact-actions { display: flex; gap: 10px; flex-wrap: wrap; }
.newact-actions button { padding: 7px 14px; border-radius: 8px; border: 1px solid var(--ui-primary); background: var(--ui-primary); color: #fff; cursor: pointer; }
.newact-actions button:disabled { opacity: 0.45; cursor: not-allowed; }
.newact-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
.newact-card { padding: 12px; border: 1px solid var(--ui-border); border-radius: 10px; background: var(--ui-surface); display: flex; flex-direction: column; gap: 6px; }
.newact-card-title { font-weight: 600; }
.newact-card-meta { font-size: 12px; color: var(--ui-muted); }
.newact-card-state { font-size: 12px; color: var(--ui-primary); }
</style>
