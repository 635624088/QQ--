<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useLicenseStore } from '@/stores/license'

const licenseStore = useLicenseStore()
const router = useRouter()
const { enabled, expired, remainingDays, expiresText } = storeToRefs(licenseStore)

/** 只在启用授权的租户实例显示；主实例（未启用授权）完全不显示。 */
const visible = computed(() => enabled.value)

const tone = computed(() => {
  if (expired.value)
    return 'expired'
  if (remainingDays.value <= 7)
    return 'warn'
  return 'normal'
})

const text = computed(() => {
  if (expired.value)
    return '授权已到期，农场已停止运行'
  if (remainingDays.value <= 7)
    return `授权即将到期，剩余 ${remainingDays.value} 天`
  return `授权剩余 ${remainingDays.value} 天`
})
</script>

<template>
  <div v-if="visible" class="license-banner" :class="`license-banner--${tone}`">
    <span class="license-banner__icon" :class="expired ? 'i-carbon-warning-alt' : 'i-carbon-time'" />
    <span class="license-banner__text">{{ text }}</span>
    <span v-if="!expired" class="license-banner__date">（{{ expiresText }} 到期）</span>
    <NButton size="tiny" type="primary" secondary @click="router.push('/redeem')">
      {{ expired ? '立即续费' : '查看授权' }}
    </NButton>
  </div>
</template>

<style scoped>
.license-banner {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
  margin: 0 var(--page-pad, 16px);
  padding: 8px 14px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.4;
}

.license-banner--normal {
  background: rgba(22, 160, 90, 0.08);
  color: #157f4a;
}

.license-banner--warn {
  background: rgba(245, 158, 11, 0.12);
  color: #b45309;
}

.license-banner--expired {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}

.license-banner__icon {
  flex-shrink: 0;
  font-size: 16px;
}

.license-banner__text {
  font-weight: var(--fw-600);
}

.license-banner__date {
  opacity: 0.85;
}

@media (max-width: 640px) {
  .license-banner {
    flex-wrap: wrap;
    font-size: 12px;
  }

  .license-banner__date {
    display: none;
  }
}
</style>
