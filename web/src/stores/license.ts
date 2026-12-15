import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import api from '@/api'

export interface LicenseStatus {
  enabled: boolean
  activated: boolean
  expired: boolean
  readOnly: boolean
  expiresAt: number
  remainingMs: number
  subject?: string
  message?: string
  /** 允许登录的农场账号数量上限（0 表示不限制） */
  maxAccounts?: number
}

const POLL_INTERVAL_MS = 60 * 1000

export const useLicenseStore = defineStore('license', () => {
  const status = ref<LicenseStatus | null>(null)
  const loading = ref(false)
  const loaded = ref(false)
  const redeemError = ref('')
  const redeeming = ref(false)
  let timer: any = null

  const enabled = computed(() => !!status.value?.enabled)
  const activated = computed(() => !!status.value?.activated)
  const expired = computed(() => !!status.value?.expired)
  const readOnly = computed(() => !!status.value?.readOnly)
  const needsRedeem = computed(() => enabled.value && (!activated.value || expired.value))
  const expiresAt = computed(() => Number(status.value?.expiresAt || 0))

  const remainingDays = computed(() => {
    if (!expiresAt.value)
      return 0
    return Math.max(0, Math.ceil((expiresAt.value - Date.now()) / (24 * 60 * 60 * 1000)))
  })

  const expiresText = computed(() => {
    if (!expiresAt.value)
      return ''
    const d = new Date(expiresAt.value)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  })

  /** 允许登录的农场账号数量上限；0 表示不限制（主实例）。 */
  const maxAccounts = computed(() => Number(status.value?.maxAccounts || 0))

  /** 是否启用账号数量配额限制。 */
  const quotaEnabled = computed(() => enabled.value && maxAccounts.value > 0)

  async function refresh() {
    if (loading.value)
      return
    loading.value = true
    try {
      const res = await api.get('/api/license/status', { timeout: 8000 })
      if (res?.data?.ok)
        status.value = res.data.data as LicenseStatus
      loaded.value = true
    }
    catch {
      // 后端不可达时保持旧状态，不打扰用户。
    }
    finally {
      loading.value = false
    }
  }

  async function redeem(code: string): Promise<boolean> {
    redeemError.value = ''
    redeeming.value = true
    try {
      const res = await api.post('/api/license/redeem', { code }, { timeout: 15000 })
      if (res?.data?.ok) {
        status.value = res.data.data as LicenseStatus
        loaded.value = true
        return true
      }
      redeemError.value = res?.data?.error || '兑换失败'
      return false
    }
    catch (error: any) {
      redeemError.value = error?.response?.data?.error || error?.message || '兑换失败'
      return false
    }
    finally {
      redeeming.value = false
    }
  }

  function startPolling() {
    if (timer)
      return
    void refresh()
    timer = setInterval(() => void refresh(), POLL_INTERVAL_MS)
  }

  function stopPolling() {
    if (!timer)
      return
    clearInterval(timer)
    timer = null
  }

  return {
    status,
    loading,
    loaded,
    redeemError,
    redeeming,
    enabled,
    activated,
    expired,
    readOnly,
    needsRedeem,
    expiresAt,
    remainingDays,
    expiresText,
    maxAccounts,
    quotaEnabled,
    refresh,
    redeem,
    startPolling,
    stopPolling,
  }
})
