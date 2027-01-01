<script setup lang="ts">
import { CircleCheck, LockKeyhole } from '@lucide/vue'
import { onMounted, ref } from 'vue'
import { api } from './client'
import ProviderForm from './ProviderForm.vue'

const linux = ref<boolean>()
const error = ref('')
const result = ref('')

onMounted(async () => {
  try {
    linux.value = (await api<{ linux: boolean }>('connection')).linux
  }
  catch {
    error.value = '连接已失效，请回到工作台核对本机设置。'
  }
})

function finish(saved: boolean) {
  sessionStorage.removeItem('local-token')
  result.value = saved ? '连接已保存到本机' : '已取消添加连接'
}
</script>

<template>
  <main>
    <div class="brand flex items-center gap-2">
      <LockKeyhole />Runwove <small>本机设置</small>
    </div>
    <section v-if="result">
      <CircleCheck />
      <h1>{{ result }}</h1>
      <p>可以关闭此页，回到原来的 AI 会话。</p>
    </section>
    <p v-else-if="error" role="alert">
      {{ error }}
    </p>
    <template v-else-if="linux !== undefined">
      <ProviderForm temporary :linux="linux" @saved="finish(true)" @cancelled="finish(false)" />
      <small>此页面 10 分钟后过期。保存连接不会授权任何项目，也不会产生试音费用。</small>
    </template>
    <p v-else>
      正在加载本机设置…
    </p>
  </main>
</template>

<style scoped>
main { width: min(92%, 510px); margin: clamp(24px, 10vh, 94px) auto }
.brand { padding: 0; margin-bottom: 18px; font-size: 20px }
.brand svg { background: var(--accent); color: white; padding: 6px; width: 30px; height: 30px; border-radius: 9px }
.brand small { margin: 0 0 0 6px; border-left: 1px solid var(--line); padding-left: 13px; font-weight: 450; font-size: 14px }
main > small { text-align: center; margin: 15px 8px }
section { padding: 48px 22px; text-align: center; border: 1px solid var(--line); background: white; border-radius: 16px }
section svg { width: 42px; height: 42px; color: #377058 }
h1 { font-size: 24px; margin: 12px 0 }
</style>
