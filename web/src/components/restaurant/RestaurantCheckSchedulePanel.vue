<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAccountStore } from '@/stores/account'
import { useStatusStore } from '@/stores/status'

const accountStore = useAccountStore()
const statusStore = useStatusStore()
const { currentAccountId } = storeToRefs(accountStore)
const { status } = storeToRefs(statusStore)
const nextChecks = computed<any>(() => status.value?.nextChecks || {})
const connected = computed(() => !!status.value?.connection?.connected)
const remain = ref(0)
let timer: number | undefined

function syncFromServer() {
  remain.value = Math.max(0, Number(nextChecks.value?.restaurantRemainSec || 0))
}
function formatDuration(seconds: number) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`
}

watch(nextChecks, syncFromServer, { immediate: true, deep: true })

const countdown = computed(() => {
  if (!connected.value) return '账号未登录'
  if (nextChecks.value?.restaurantPaused) return '已暂停'
  if (remain.value > 0) return formatDuration(remain.value)
  return '巡查中...'
})
const stateLabel = computed(() => {
  if (!connected.value) return '未连接'
  if (nextChecks.value?.restaurantPaused) return '策略已关闭'
  if (nextChecks.value?.restaurantDeferred) return '网关退避'
  if (remain.value === 0) return '正在巡查'
  return '等待巡查'
})
const stateClass = computed(() => {
  if (!connected.value || nextChecks.value?.restaurantPaused) return 'bg-gray-100 text-gray-500 dark:bg-gray-700'
  if (nextChecks.value?.restaurantDeferred) return 'bg-amber-100 text-amber-700 dark:bg-amber-900/40'
  return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40'
})
const lastAtText = computed(() => {
  const ts = Number(nextChecks.value?.restaurantLastAt || 0)
  return ts ? new Date(ts).toLocaleTimeString('zh-CN', { hour12: false }) : '尚未巡查'
})
const intervalSec = computed(() => Number(nextChecks.value?.restaurantIntervalSec || 20))
const restockPercent = computed(() => Number(nextChecks.value?.restaurantRestockPercent || 30))
const simulateEnabled = computed(() => nextChecks.value?.restaurantSimulateEnabled !== false)

onMounted(() => {
  syncFromServer()
  if (currentAccountId.value) void statusStore.fetchStatus(currentAccountId.value)
  timer = window.setInterval(() => {
    if (remain.value > 0) remain.value--
  }, 1000)
})
onBeforeUnmount(() => { if (timer) window.clearInterval(timer) })
</script>

<template>
  <section class="farm-card rounded-2xl p-4 sm:p-5">
    <h4 class="mb-3 flex items-center gap-2 font-bold">
      <span class="i-carbon-time text-amber-600" />下次巡查倒计时
      <small class="rounded-full px-2 py-0.5 text-xs font-normal" :class="stateClass">{{ stateLabel }}</small>
    </h4>
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
        <span class="i-carbon-restaurant text-lg text-amber-500" />
        <span>餐厅自动巡查</span>
      </div>
      <div class="text-xl tabular-nums font-bold">{{ countdown }}</div>
    </div>
    <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
      <div class="rounded-xl bg-gray-50 px-3 py-2 text-xs dark:bg-gray-800/50">
        <div class="text-gray-500">巡查间隔</div>
        <div class="mt-0.5 font-semibold tabular-nums">{{ intervalSec }} 秒</div>
      </div>
      <div class="rounded-xl bg-gray-50 px-3 py-2 text-xs dark:bg-gray-800/50">
        <div class="text-gray-500">补货阈值</div>
        <div class="mt-0.5 font-semibold tabular-nums">低于 {{ restockPercent }}%</div>
      </div>
      <div class="rounded-xl bg-gray-50 px-3 py-2 text-xs dark:bg-gray-800/50">
        <div class="text-gray-500">上次巡查</div>
        <div class="mt-0.5 font-semibold tabular-nums">{{ lastAtText }}</div>
      </div>
      <div class="rounded-xl bg-gray-50 px-3 py-2 text-xs dark:bg-gray-800/50">
        <div class="text-gray-500">自动迎客</div>
        <div class="mt-0.5 font-semibold" :class="simulateEnabled ? 'text-emerald-600' : 'text-gray-500'">
          {{ simulateEnabled ? '已开启' : '已关闭' }}
        </div>
      </div>
    </div>
  </section>
</template>
