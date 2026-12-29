import { defineStore } from 'pinia'
import { ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'

export type RestaurantPage = 'overview' | 'tasks' | 'recipes' | 'staff' | 'build' | 'study' | 'events' | 'items'

export const useRestaurantStore = defineStore('restaurant', () => {
  const pages = ref<Record<string, any>>({})
  const loadingPage = ref<RestaurantPage | ''>('')
  const busy = ref(false)
  const error = ref('')
  const notice = ref('')
  let owner = ''
  let generation = 0

  function reset(accountId = '') {
    generation++
    owner = accountId
    pages.value = {}
    loadingPage.value = ''
    busy.value = false
    error.value = ''
    notice.value = ''
  }

  function current(accountId: string, version?: number) {
    return accountId === owner && (version === undefined || version === generation)
  }

  async function load(accountId: string, page: RestaurantPage, force = false) {
    if (!accountId)
      return
    if (owner !== accountId)
      reset(accountId)
    if (!force && pages.value[page] && !error.value)
      return
    const version = ++generation
    loadingPage.value = page
    error.value = ''
    try {
      const response = await api.get('/api/restaurant/page', {
        params: { page },
        headers: { 'x-account-id': accountId },
        timeout: 45000,
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(response.data?.error || '餐厅数据读取失败')
      if (current(accountId, version))
        pages.value = { ...pages.value, [page]: response.data.data }
    }
    catch (cause) {
      if (current(accountId, version))
        error.value = getApiErrorMessage(cause, '餐厅数据读取失败')
    }
    finally {
      if (current(accountId, version) && loadingPage.value === page)
        loadingPage.value = ''
    }
  }

  async function operate(accountId: string, action: string, input: any = {}) {
    if (!accountId || busy.value)
      return null
    busy.value = true
    error.value = ''
    try {
      const response = await api.post('/api/restaurant/action', { action, input }, {
        headers: { 'x-account-id': accountId },
        timeout: 60000,
      } as any)
      if (!response.data?.ok)
        throw new Error(response.data?.error || '餐厅操作失败')
      return response.data.data
    }
    catch (cause) {
      error.value = getApiErrorMessage(cause, '餐厅操作失败')
      throw cause
    }
    finally {
      busy.value = false
    }
  }

  async function claimEvents(accountId: string) {
    if (!accountId || busy.value)
      return 0
    busy.value = true
    error.value = ''
    try {
      const response = await api.post('/api/restaurant/events/claim', {}, { headers: { 'x-account-id': accountId }, timeout: 60000 } as any)
      if (!response.data?.ok)
        throw new Error(response.data?.error || '活动领奖失败')
      return Number(response.data.data || 0)
    }
    catch (cause) {
      error.value = getApiErrorMessage(cause, '活动领奖失败')
      throw cause
    }
    finally {
      busy.value = false
    }
  }

  function clearNotice() {
    notice.value = ''
  }

  return { pages, loadingPage, busy, error, notice, reset, load, operate, claimEvents, clearNotice }
})
