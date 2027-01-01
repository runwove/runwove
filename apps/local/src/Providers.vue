<script setup lang="ts">
import type { Providers } from './client'
import { CheckCircle2, KeyRound, ShieldCheck, Trash2, Unplug } from '@lucide/vue'
import { onMounted, ref, shallowRef } from 'vue'
import { api } from './client'

const providers = shallowRef<Providers>()
const error = ref('')
const busy = ref(false)
const remove = ref('')
const input = ref<HTMLInputElement>()
const storage = ref('system')

async function load(action?: () => Promise<unknown>) {
  if (busy.value)
    return
  busy.value = true
  error.value = ''
  try {
    await action?.()
    providers.value = await api('providers')
    remove.value = ''
  }
  catch (err) {
    error.value = (err as Error).message
  }
  finally {
    busy.value = false
  }
}

function save() {
  const field = input.value!
  const body = JSON.stringify({
    secret: field.value.trim(),
    storage: storage.value,
  })
  field.value = ''
  load(() => api('providers', { method: 'POST', body }))
}

function disconnect(id: string) {
  load(() => api(`providers/${id}`, { method: 'DELETE' }))
}

onMounted(() => load())
</script>

<template>
  <h1>服务连接</h1>
  <p class="meta">
    连接保存在本机。每个项目单独授权，试音前还会确认原文和费用。
  </p>
  <p v-if="error" role="alert">
    {{ error }}
  </p>
  <div v-if="providers" class="grid gap-5 items-start md:grid-cols-2 max-w-250">
    <form class="card grid gap-5" autocomplete="off" @submit.prevent="save">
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
      <label v-if="providers.linux">凭据存储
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
      <button class="primary" :disabled="busy">
        保存到本机
      </button>
    </form>
    <section class="card">
      <h2>本机连接 · {{ providers.connections.length }}</h2>
      <p v-if="!providers.connections.length" class="mt-5">
        还没有连接。无需配音时可直接使用工作流。
      </p>
      <div v-for="item in providers.connections" :key="item.id" class="entry">
        <div class="flex flex-wrap gap-2 items-center">
          <strong>MiniMax · {{ item.id.slice(0, 8) }}</strong>
          <span class="badge" :class="{ amber: !item.available }">
            <CheckCircle2 v-if="item.available" /><Unplug v-else />{{ item.available ? '本机可用' : '凭据不可用' }}
          </span>
        </div>
        <small>{{ item.storage === 'system' ? '系统密钥服务' : 'Linux 内核密钥环' }} · {{ item.grants }} 项授权</small>
        <div v-if="remove === item.id" class="mt-3">
          <p>将删除本机密钥并撤销这条连接的全部授权，保留项目和产物。</p>
          <div class="flex gap-2 mt-3">
            <button :disabled="busy" @click="remove = ''">
              取消
            </button>
            <button :disabled="busy" class="primary" @click="disconnect(item.id)">
              确认删除
            </button>
          </div>
        </div>
        <button v-else class="mt-3" :disabled="busy" @click="remove = item.id">
          <Trash2 />移除连接
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.card { padding: 24px; background: white; border: 1px solid var(--line); border-radius: 16px }
.mark { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 12px; background: #fff1e7; color: var(--accent) }
.mark svg { width: 22px; height: 22px }
.notice { font-size: 13px; padding: 13px; background: #f4f6f1; border-radius: 10px; color: #477458 }
.entry { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line) }
</style>
