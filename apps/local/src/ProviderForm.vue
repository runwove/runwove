<script setup lang="ts">
import { KeyRound, ShieldCheck } from '@lucide/vue'
import { ref } from 'vue'
import { api } from './client'

const props = defineProps<{ linux: boolean, disabled?: boolean, temporary?: boolean }>()
const emit = defineEmits<{ saved: [], cancelled: [] }>()
const input = ref<HTMLInputElement>()
const storage = ref('system')
const busy = ref(false)
const error = ref('')

async function finish(save: boolean) {
  if (busy.value || props.disabled)
    return
  busy.value = true
  error.value = ''
  const field = input.value!
  const body = save
    ? JSON.stringify({
        secret: field.value.trim(),
        storage: storage.value,
      })
    : undefined
  field.value = ''
  try {
    if (!save) {
      await api('connection/cancel', { method: 'POST' })
      emit('cancelled')
      return
    }
    await api(props.temporary ? 'connection/submit' : 'providers', { method: 'POST', body })
    emit('saved')
  }
  catch (e) {
    error.value = e instanceof TypeError
      ? '连接已结束，请先核对本机连接状态。'
      : (e as Error).message
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="card grid gap-5" autocomplete="off" @submit.prevent="finish(true)">
    <div class="flex gap-3 items-center">
      <div class="mark">
        <KeyRound />
      </div>
      <div>
        <h2>添加 MiniMax 连接</h2>
        <small>中国区 · Speech 2.8 HD</small>
      </div>
    </div>
    <label>MiniMax API Key
      <input ref="input" required autocomplete="new-password" type="password" minlength="12" maxlength="2048" spellcheck="false" placeholder="在本机填写密钥">
    </label>
    <label v-if="linux">凭据存储
      <select v-model="storage">
        <option value="system">桌面密钥服务</option>
        <option value="keyutils">Linux 内核密钥环</option>
      </select>
      <small>{{ storage === 'system' ? '需要可用的 Secret Service。' : '仅同一密钥会话可用，重启后需重新添加。' }}</small>
    </label>
    <div class="notice flex gap-2">
      <ShieldCheck />
      <p>密钥交给系统保管。保存时只检查本机读写，不访问 MiniMax，也不会把密钥发给工作台会话。</p>
    </div>
    <p v-if="error" role="alert">
      {{ error }}
    </p>
    <div class="flex justify-end gap-3">
      <button v-if="temporary" type="button" :disabled="busy" @click="finish(false)">
        取消
      </button>
      <button class="primary" :disabled="busy || disabled">
        保存到本机
      </button>
    </div>
  </form>
</template>

<style scoped>
.card { padding: 24px; background: white; border: 1px solid var(--line); border-radius: 16px }
.mark { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 12px; background: #fff1e7; color: var(--accent) }
.mark svg { width: 22px; height: 22px }
.notice { font-size: 13px; padding: 13px; background: #f4f6f1; border-radius: 10px; color: #477458 }
</style>
