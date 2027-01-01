<script setup lang="ts">
import type { Providers } from './client'
import { CheckCircle2, Trash2, Unplug } from '@lucide/vue'
import { onMounted, ref, shallowRef } from 'vue'
import { api } from './client'
import ProviderForm from './ProviderForm.vue'

const providers = shallowRef<Providers>()
const error = ref('')
const busy = ref(false)
const remove = ref('')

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
    <ProviderForm :linux="providers.linux" :disabled="busy" @saved="load()" />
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
.entry { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line) }
</style>
