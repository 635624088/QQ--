<script setup lang="ts">
import { computed, ref } from 'vue'
import EmptyState from '@/components/ui/EmptyState.vue'

const props = withDefaults(defineProps<{
  tables?: any[]
  extraOrders?: any[]
  stats?: any
  bounds?: any
  now?: number
}>(), { tables: () => [], extraOrders: () => [], stats: null, bounds: null, now: 0 })

const selectedNo = ref(0)
const tables = computed<any[]>(() => props.tables || [])
const stats = computed(() => props.stats || {
  total: tables.value.length,
  occupied: tables.value.filter(t => t.status === 'dining' || t.status === 'pending').length,
  checkout: tables.value.filter(t => t.status === 'checkout').length,
  empty: tables.value.filter(t => t.status === 'empty').length,
})
const tableByKey = computed(() => new Map(tables.value.map(t => [`${t.x}:${t.y}`, t])))

const grid = computed(() => {
  const b = props.bounds
  if (!b || !tables.value.length) return { cols: [] as number[], rows: [] as number[] }
  const cols: number[] = []
  const rows: number[] = []
  for (let x = b.minX; x <= b.maxX; x++) cols.push(x)
  for (let y = b.minY; y <= b.maxY; y++) rows.push(y)
  return { cols, rows }
})

const STATUS_META: Record<string, { label: string, card: string, cell: string, dot: string }> = {
  empty: { label: '空闲', card: 'border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800/50', cell: 'border-gray-200 bg-gray-50 text-gray-400 dark:border-gray-700 dark:bg-gray-800/60', dot: 'bg-gray-400' },
  dining: { label: '用餐中', card: 'border-amber-400 bg-amber-50/70 dark:border-amber-600 dark:bg-amber-900/20', cell: 'border-amber-400 bg-amber-100 text-amber-800 dark:border-amber-600 dark:bg-amber-900/40 dark:text-amber-200', dot: 'bg-amber-500' },
  checkout: { label: '待结账', card: 'border-emerald-400 bg-emerald-50/70 dark:border-emerald-600 dark:bg-emerald-900/20', cell: 'border-emerald-400 bg-emerald-100 text-emerald-800 dark:border-emerald-600 dark:bg-emerald-900/40 dark:text-emerald-200', dot: 'bg-emerald-500' },
  pending: { label: '待上菜', card: 'border-sky-400 bg-sky-50/70 dark:border-sky-600 dark:bg-sky-900/20', cell: 'border-sky-400 bg-sky-100 text-sky-800 dark:border-sky-600 dark:bg-sky-900/40 dark:text-sky-200', dot: 'bg-sky-500' },
}
const statusMeta = (status: string) => STATUS_META[status] || STATUS_META.empty

function tableAt(x: number, y: number) {
  return tableByKey.value.get(`${x}:${y}`) || null
}
function remainText(order: any) {
  if (!order) return ''
  if (order.status === 'pending') return '等待上菜'
  if (order.status === 'checkout') return '可结账'
  const sec = Math.max(0, Math.ceil((Number(order.checkoutAtMs || 0) - Number(props.now || Date.now())) / 1000))
  return `${sec} 秒后结账`
}
function toggleSelect(no: number) {
  selectedNo.value = selectedNo.value === no ? 0 : no
}
</script>

<template>
  <section class="farm-card rounded-2xl p-4 sm:p-5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h4 class="flex items-center gap-2 font-bold">
        <span class="i-carbon-grid text-amber-600" />桌位分布
        <small class="text-xs font-normal text-gray-500">按大厅桌椅摆放顺序对应就餐位 1–{{ stats.total }}</small>
      </h4>
      <div class="flex flex-wrap gap-2 text-xs">
        <span class="rounded-full bg-gray-100 px-2 py-0.5 dark:bg-gray-800">总数 {{ stats.total }}</span>
        <span class="rounded-full bg-amber-100 px-2 py-0.5 text-amber-700 dark:bg-amber-900/40 dark:text-amber-200">用餐中 {{ stats.occupied }}</span>
        <span class="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200">待结账 {{ stats.checkout }}</span>
        <span class="rounded-full bg-gray-100 px-2 py-0.5 text-gray-600 dark:bg-gray-800 dark:text-gray-300">空闲 {{ stats.empty }}</span>
      </div>
    </div>

    <EmptyState v-if="!tables.length" class="mt-3" title="还没有摆放桌椅" description="在游戏内餐厅装修界面摆放桌椅后，这里会显示每个桌位的实时状态" icon="i-carbon-chair" />
    <template v-else>
      <div class="mt-4 overflow-x-auto pb-1">
        <div class="inline-block rounded-xl border border-gray-200 bg-gray-50/60 p-3 dark:border-gray-700 dark:bg-gray-900/40">
          <div class="mb-1 flex items-center gap-2 text-xs text-gray-500">
            <span class="i-carbon-map" />大厅平面坐标 <span class="font-mono">{{ grid.rows.length }} × {{ grid.cols.length }}</span>
          </div>
          <div class="space-y-1" :style="{ minWidth: `${grid.cols.length * 52 + 28}px` }">
            <div v-for="y in grid.rows" :key="`row-${y}`" class="flex gap-1">
              <div v-for="x in grid.cols" :key="`cell-${x}-${y}`" class="flex h-11 w-11 items-center justify-center rounded-lg border text-xs font-semibold transition"
                :class="tableAt(x, y) ? `${statusMeta(tableAt(x, y).status).cell} ${selectedNo === tableAt(x, y).tableNo ? 'ring-2 ring-amber-500' : ''}` : 'border-transparent bg-transparent'"
                :title="tableAt(x, y) ? `桌位 #${tableAt(x, y).tableNo} (${x},${y}) · ${statusMeta(tableAt(x, y).status).label}` : ''"
                @click="tableAt(x, y) && toggleSelect(tableAt(x, y).tableNo)">
                <template v-if="tableAt(x, y)">
                  <div class="flex flex-col items-center leading-tight">
                    <span>#{{ tableAt(x, y).tableNo }}</span>
                    <span class="mt-0.5 flex items-center gap-1 text-[10px] font-normal">
                      <i class="inline-block h-1.5 w-1.5 rounded-full" :class="statusMeta(tableAt(x, y).status).dot" />
                      {{ statusMeta(tableAt(x, y).status).label }}
                    </span>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        <div v-for="table in tables" :key="table.tableNo" class="cursor-pointer rounded-xl border p-3 transition"
          :class="[statusMeta(table.status).card, selectedNo === table.tableNo ? 'ring-2 ring-amber-500' : '']"
          @click="toggleSelect(table.tableNo)">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 font-bold">
              <span class="i-carbon-chair text-amber-600" />桌位 #{{ table.tableNo }}
            </div>
            <span class="rounded-full px-2 py-0.5 text-[11px]" :class="statusMeta(table.status).cell">
              {{ statusMeta(table.status).label }}
            </span>
          </div>
          <div class="mt-1 font-mono text-[11px] text-gray-500">坐标 ({{ table.x }}, {{ table.y }}) · 就餐位 {{ table.order?.placeId ?? '-' }} · 实例 #{{ table.instanceId }}</div>
          <template v-if="table.order">
            <div class="mt-2 space-y-0.5 text-xs">
              <div class="truncate">主菜：{{ table.order.mainDishName || '—' }}</div>
              <div class="truncate">配餐：{{ table.order.sideDishName || '—' }}</div>
              <div class="flex items-center justify-between pt-1 text-[11px] text-gray-500">
                <span>订单 #{{ table.order.orderId || '待下单' }}</span>
                <span :class="table.order.status === 'checkout' ? 'font-semibold text-emerald-600' : ''">{{ remainText(table.order) }}</span>
              </div>
            </div>
          </template>
          <div v-else class="mt-2 text-xs text-gray-400">暂无顾客，等待迎客下单…</div>
        </div>
      </div>

      <div v-if="extraOrders.length" class="mt-3 rounded-xl border border-amber-300 bg-amber-50/60 p-3 text-xs dark:border-amber-700 dark:bg-amber-900/20">
        <div class="font-bold">其他就餐位（未对应到已摆放桌椅）</div>
        <div v-for="order in extraOrders" :key="order.placeId" class="mt-1">
          就餐位 {{ order.placeId }} · {{ order.mainDishName }} / {{ order.sideDishName }} · {{ statusMeta(order.status).label }} · {{ remainText(order) }}
        </div>
      </div>
    </template>
  </section>
</template>
