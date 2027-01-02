<script setup lang="ts">
import type { openProviderApproval } from '@runwove/runtime-local'
import { CircleAlert, CircleCheck, ShieldCheck } from '@lucide/vue'
import { onMounted, ref, shallowRef } from 'vue'
import { api } from './client'
import ProviderDecision from './ProviderDecision.vue'
import SpeechReceipt from './SpeechReceipt.vue'

type Info = Awaited<ReturnType<typeof openProviderApproval>>['info']
const info = shallowRef<Info>()
const busy = ref(false)
const titles = {
  bind: '确认项目授权',
  sample: '确认单次试音',
  reconcile: '核对试音记录',
}
const messages = {
  acknowledged: '已解除等待，未重发试音请求',
  authorized: '项目授权完成，未发送试音请求',
  sampled: '试音已保存，等待你在会话中审阅',
  cancelled: '已取消本次操作',
  check_required: '请核对项目状态和服务记录，避免重复操作',
}
const result = ref<keyof typeof messages>()

function finish(status: keyof typeof messages) {
  sessionStorage.removeItem('local-token')
  info.value = undefined
  result.value = status
}

onMounted(async () => {
  try {
    info.value = await api<Info>('approval')
  }
  catch {
    finish('check_required')
  }
})

async function decide(approve: boolean, activated = false) {
  if (!info.value || busy.value)
    return
  busy.value = true
  const { kind, plan } = info.value
  try {
    const reply = await api<{ status: keyof typeof messages }>(approve ? 'approval/submit' : 'approval/cancel', {
      method: 'POST',
      body: approve
        ? JSON.stringify({
            planId: plan.planId,
            activated: kind === 'sample'
              ? activated
              : undefined,
          })
        : undefined,
    })
    finish(reply.status)
  }
  catch {
    finish('check_required')
  }
}
</script>

<template>
  <main>
    <div class="brand flex items-center gap-2">
      <ShieldCheck />Runwove <small>本机确认</small>
    </div>
    <section v-if="result" class="done" role="status">
      <CircleAlert v-if="result === 'check_required'" class="warn" />
      <CircleCheck v-else />
      <h1>{{ messages[result] }}</h1>
      <p>可以关闭此页，回到原来的 AI 会话。</p>
    </section>
    <section v-else-if="info">
      <div class="heading">
        <h1>{{ titles[info.kind] }}</h1>
        <p v-if="info.kind !== 'bind'">
          {{ info.project }} · {{ info.workflow.name }}@{{ info.workflow.version }}
        </p>
        <p v-if="info.kind !== 'bind' && info.workflow.registry">
          @{{ info.workflow.registry.author }} · {{ info.workflow.registry.origin }}
        </p>
        <small><bdi>{{ info.root }}</bdi> · 修订 {{ info.revision }}</small>
      </div>
      <SpeechReceipt v-if="info.kind === 'reconcile'" :receipt="info.plan" :busy="busy" cancellable @cancel="decide(false)" @confirm="decide(true)" />
      <ProviderDecision v-else :plan="info.plan" :busy="busy" @cancel="decide(false)" @confirm="decide(true, $event)" />
    </section>
    <p v-else>
      正在读取确认内容…
    </p>
    <small v-if="!result" class="hint">仅本次操作有效 · 10 分钟后过期</small>
  </main>
</template>

<style scoped>
main { width: min(92%, 540px); margin: clamp(18px, 5vh, 64px) auto; --pad: clamp(18px, 4vw, 28px) }
.brand { padding: 0; margin-bottom: 16px; font-size: 20px }
.brand svg { color: white; padding: 6px; width: 30px; height: 30px; border-radius: 9px; background: var(--accent) }
.brand small { margin: 0 0 0 6px; border-left: 1px solid var(--line); padding-left: 13px; font-weight: 450; font-size: 14px }
section { border: 1px solid var(--line); background: white; overflow: hidden; border-radius: 16px; box-shadow: 0 9px 35px #33392708 }
.heading, .decision { padding: var(--pad) }
.heading { background: #fff9f4; border-bottom: 1px solid #f2e9df }
h1 { font-size: 23px }
p { font-size: 14px; margin-top: 8px }
.hint { text-align: center; margin: 15px 8px }
.done { padding: 48px 22px; text-align: center }
.done svg { width: 42px; height: 42px; color: #377058; margin-bottom: 12px }
.done .warn { color: var(--accent) }
</style>
