<script setup lang="ts">
import { NAlert, NButton, NCard, NInput, NSpace } from 'naive-ui/es'
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useLicenseStore } from '@/stores/license'

const licenseStore = useLicenseStore()
const router = useRouter()
const { enabled, activated, expired, redeemError, redeeming, expiresText, remainingDays } = storeToRefs(licenseStore)

const code = ref('')

const stateText = computed(() => {
  if (!activated.value)
    return '尚未激活'
  if (expired.value)
    return '已到期'
  return '使用中'
})

const stateType = computed(() => {
  if (!activated.value || expired.value)
    return 'error'
  return 'success'
})

async function onRedeem() {
  const value = code.value.trim()
  if (!value)
    return
  const ok = await licenseStore.redeem(value)
  if (ok)
    code.value = ''
}

onMounted(() => {
  void licenseStore.refresh()
})
</script>

<template>
  <div class="redeem-page">
    <NCard v-if="!enabled" title="授权管理" class="redeem-card">
      <NAlert type="info" :show-icon="true">
        当前实例未启用授权校验，无需兑换码。
      </NAlert>
      <template #footer>
        <NButton @click="router.back()">
          返回
        </NButton>
      </template>
    </NCard>

    <NCard v-else title="授权码兑换" class="redeem-card">
      <NSpace vertical :size="16">
        <NAlert :type="stateType" :show-icon="true" :title="`当前状态：${stateText}`">
          <template v-if="activated && !expired">
            到期时间：{{ expiresText }}，剩余 {{ remainingDays }} 天
          </template>
          <template v-else-if="expired">
            授权已到期，农场已停止运行。兑换新的授权码即可立即恢复。
          </template>
          <template v-else>
            输入管理员提供的兑换码即可激活使用。
          </template>
        </NAlert>

        <div class="redeem-field">
          <label class="redeem-label" for="redeem-code">兑换码</label>
          <NInput
            id="redeem-code"
            v-model:value="code"
            type="textarea"
            :rows="2"
            placeholder="粘贴以 FARM- 开头的兑换码"
            :disabled="redeeming"
            :status="redeemError ? 'error' : undefined"
            @keyup.enter="onRedeem"
          />
        </div>

        <NAlert v-if="redeemError" type="error" :show-icon="true">
          {{ redeemError }}
        </NAlert>

        <div class="redeem-actions">
          <NButton type="primary" :loading="redeeming" :disabled="!code.trim()" @click="onRedeem">
            立即兑换
          </NButton>
          <NButton quaternary @click="router.back()">
            返回
          </NButton>
        </div>
      </NSpace>
    </NCard>
  </div>
</template>

<style scoped>
.redeem-page {
  display: flex;
  justify-content: center;
  padding-top: 8px;
}

.redeem-card {
  width: 100%;
  max-width: 620px;
}

.redeem-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.redeem-label {
  color: var(--ui-ink);
  font-size: 13px;
  font-weight: var(--fw-600);
}

.redeem-actions {
  display: flex;
  gap: 10px;
}
</style>
