<script setup lang="ts">
/**
 * 餐厅 2.5D 房间视图（等距投影）。
 * 相比平面坐标图能直观看出房间纵深、桌位前后关系与墙体边界。
 */
import { computed } from 'vue'
import { useRestaurantStore } from '@/stores/restaurant'

const props = defineProps<{
  furnitures?: any[]
  furnitureConfigs?: any[]
  expansion?: any
}>()

const store = useRestaurantStore()
const tables = computed<any[]>(() => store.pages?.overview?.tables || [])

const STAGE_W = 900
const STAGE_H = 520
const CENTER_X = 450
const CENTER_Y = 210

const configMap = computed(() => new Map((props.furnitureConfigs || []).map((row: any) => [Number(row.id), row])))
const placed = computed<any[]>(() => (props.furnitures || []).filter((f: any) => f?.placement))

const tableStateMap = computed(() => {
  const map = new Map<number, any>()
  for (const t of tables.value) map.set(Number(t.instanceId), t)
  return map
})

const grid = computed(() => {
  let maxX = 1
  let maxY = 1
  for (const f of placed.value) {
    const cfg: any = configMap.value.get(Number(f.item_id))
    const w = Number(cfg?.grid_size?.width || 1)
    const h = Number(cfg?.grid_size?.height || 1)
    maxX = Math.max(maxX, Number(f.placement?.position_x || 0) + w)
    maxY = Math.max(maxY, Number(f.placement?.position_y || 0) + h)
  }
  const ex = Number(props.expansion?.x || 0)
  const ey = Number(props.expansion?.y || 0)
  const cols = Math.max(4, Math.min(28, Math.max(maxX, ex, 4)))
  const rows = Math.max(4, Math.min(28, Math.max(maxY, ey, 4)))
  const tw = Math.min(40, (STAGE_W - 170) / Math.max(cols, rows))
  const th = tw * 0.5
  const mid = (2 + cols + rows) / 2
  return { cols, rows, tw, th, mid, wallH: Math.min(112, th * 5.4) }
})

function cellToIso(x: number, y: number) {
  const g = grid.value
  return { px: CENTER_X + (x - y) * (g.tw / 2), py: CENTER_Y + (x + y - g.mid) * (g.th / 2) }
}

function footprintDiamond(x: number, y: number, w: number, h: number) {
  const g = grid.value
  const hw = g.tw / 2
  const hh = g.th / 2
  const top = cellToIso(x, y)
  const right = cellToIso(x + w - 1, y)
  const bottom = cellToIso(x + w - 1, y + h - 1)
  const left = cellToIso(x, y + h - 1)
  return {
    top: `${top.px},${top.py - hh}`,
    right: `${right.px + hw},${right.py}`,
    bottom: `${bottom.px},${bottom.py + hh}`,
    left: `${left.px - hw},${left.py}`,
    raw: { top, right, bottom, left, hw, hh },
  }
}

const roomFloor = computed(() => {
  const g = grid.value
  const d = footprintDiamond(1, 1, g.cols, g.rows)
  return `${d.top} ${d.right} ${d.bottom} ${d.left}`
})

const leftWall = computed(() => {
  const g = grid.value
  const hw = g.tw / 2
  const hh = g.th / 2
  const top = cellToIso(1, 1)
  const left = cellToIso(1, g.rows)
  const h = g.wallH
  return `${top.px},${top.py - hh} ${left.px - hw},${left.py} ${left.px - hw},${left.py - h} ${top.px},${top.py - hh - h}`
})

const rightWall = computed(() => {
  const g = grid.value
  const hw = g.tw / 2
  const hh = g.th / 2
  const top = cellToIso(1, 1)
  const right = cellToIso(g.cols, 1)
  const h = g.wallH
  return `${top.px},${top.py - hh} ${right.px + hw},${right.py} ${right.px + hw},${right.py - h} ${top.px},${top.py - hh - h}`
})

const STATUS_COLORS: Record<string, { fill: string; side: string; label: string }> = {
  empty: { fill: '#cbd5e1', side: '#94a3b8', label: '空闲' },
  dining: { fill: '#34d399', side: '#059669', label: '用餐中' },
  pending: { fill: '#60a5fa', side: '#2563eb', label: '待上菜' },
  checkout: { fill: '#fbbf24', side: '#d97706', label: '待结账' },
}

const TYPE_COLORS: Record<string, string> = {
  桌椅: '#f0abfc',
  灶台: '#fdba74',
  柜台: '#a5b4fc',
  装饰: '#86efac',
  植物: '#bef264',
  冰箱: '#bae6fd',
  座椅: '#fda4af',
}

function furnitureHeight(cfg: any): number {
  const type = String(cfg?.furniture_type || '')
  if (type.includes('灶') || type.includes('冰')) return 20
  if (type.includes('装饰') || type.includes('植物')) return 24
  if (type.includes('柜')) return 18
  if (type.includes('桌')) return 13
  return 10
}

interface Block { key: string; top: string; rightSide: string; frontSide: string; fill: string; side: string; label: string; cx: number; cy: number }

const blocks = computed<Block[]>(() => {
  const list: Block[] = []
  const items = [...placed.value].sort((a: any, b: any) => {
    const ax = Number(a.placement?.position_x || 0) + Number(a.placement?.position_y || 0)
    const bx = Number(b.placement?.position_x || 0) + Number(b.placement?.position_y || 0)
    return ax - bx
  })
  for (const f of items) {
    const cfg: any = configMap.value.get(Number(f.item_id))
    const type = String(cfg?.furniture_type || '家具')
    const w = Math.max(1, Number(cfg?.grid_size?.width || 1))
    const h = Math.max(1, Number(cfg?.grid_size?.height || 1))
    const x = Number(f.placement?.position_x || 1)
    const y = Number(f.placement?.position_y || 1)
    const d = footprintDiamond(x, y, w, h)
    const height = furnitureHeight(cfg)
    const { top, right, bottom, left, hw, hh } = d.raw
    const isTable = type === '桌椅' || Number(f.item_id) === 18010001
    const state = tableStateMap.value.get(Number(f.instance_id))
    const status = isTable ? (state?.status || 'empty') : ''
    const palette = isTable ? STATUS_COLORS[status] || STATUS_COLORS.empty : null
    const fill = palette ? palette.fill : TYPE_COLORS[type] || '#cbd5e1'
    const side = palette ? palette.side : '#94a3b8'
    const topPts = [
      `${top.px},${top.py - hh - height}`,
      `${right.px + hw},${right.py - height}`,
      `${bottom.px},${bottom.py + hh - height}`,
      `${left.px - hw},${left.py - height}`,
    ].join(' ')
    list.push({
      key: String(f.instance_id),
      top: topPts,
      rightSide: `${right.px + hw},${right.py} ${bottom.px},${bottom.py + hh} ${bottom.px},${bottom.py + hh - height} ${right.px + hw},${right.py - height}`,
      frontSide: `${bottom.px},${bottom.py + hh} ${left.px - hw},${left.py} ${left.px - hw},${left.py - height} ${bottom.px},${bottom.py + hh - height}`,
      fill,
      side,
      label: isTable ? `#${state?.tableNo ?? ''}` : '',
      cx: (top.px + right.px + bottom.px + left.px) / 4,
      cy: (top.py + right.py + bottom.py + left.py) / 4 - height - 6,
    })
  }
  return list
})

const legend = computed(() => [
  { label: '空闲', color: STATUS_COLORS.empty.fill },
  { label: '用餐中', color: STATUS_COLORS.dining.fill },
  { label: '待上菜', color: STATUS_COLORS.pending.fill },
  { label: '待结账', color: STATUS_COLORS.checkout.fill },
])
</script>

<template>
  <div class="room-2d5">
    <div class="room-2d5__stage">
      <svg :viewBox="`0 0 ${STAGE_W} ${STAGE_H}`" class="room-2d5__svg">
        <defs>
          <linearGradient id="roomFloorGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#fef3c7" />
            <stop offset="100%" stop-color="#fde68a" />
          </linearGradient>
          <linearGradient id="roomWallGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#e7e5e4" />
            <stop offset="100%" stop-color="#d6d3d1" />
          </linearGradient>
          <filter id="roomShadow" x="-40%" y="-40%" width="180%" height="180%">
            <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#0f172a" flood-opacity="0.22" />
          </filter>
        </defs>

        <polygon :points="leftWall" fill="url(#roomWallGrad)" stroke="#a8a29e" stroke-width="1" />
        <polygon :points="rightWall" fill="#f5f5f4" stroke="#a8a29e" stroke-width="1" />
        <polygon :points="roomFloor" fill="url(#roomFloorGrad)" stroke="#b45309" stroke-width="1.5" filter="url(#roomShadow)" />

        <g v-for="b in blocks" :key="b.key">
          <polygon :points="b.rightSide" :fill="b.side" opacity="0.92" />
          <polygon :points="b.frontSide" :fill="b.side" opacity="0.75" />
          <polygon :points="b.top" :fill="b.fill" stroke="#ffffff" stroke-width="1" stroke-opacity="0.75" />
          <text v-if="b.label" :x="b.cx" :y="b.cy" text-anchor="middle" font-size="11" font-weight="700" fill="#1f2937">{{ b.label }}</text>
        </g>
      </svg>
    </div>
    <div class="room-2d5__legend">
      <span v-for="item in legend" :key="item.label" class="room-2d5__legend-item">
        <i :style="{ background: item.color }" />{{ item.label }}
      </span>
      <span class="room-2d5__meta">{{ grid.cols }} × {{ grid.rows }} 格 · {{ placed.length }} 件家具</span>
    </div>
  </div>
</template>

<style scoped>
.room-2d5 { display: flex; flex-direction: column; gap: 8px; }
.room-2d5__stage {
  overflow-x: auto;
  border-radius: 12px;
  background: linear-gradient(180deg, #f8fafc 0%, #eef2f7 100%);
  border: 1px solid var(--ui-border-color, #e2e8f0);
}
.room-2d5__svg { display: block; width: 100%; min-width: 620px; height: auto; }
.room-2d5__legend { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: #64748b; }
.room-2d5__legend-item { display: inline-flex; align-items: center; gap: 4px; }
.room-2d5__legend-item i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
.room-2d5__meta { margin-left: auto; }
</style>
