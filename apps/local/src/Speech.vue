<script setup lang="ts">
import type { BindingPlan, Run, SpeechPlan } from './client'
import { AudioLines } from '@lucide/vue'
import { computed, ref, shallowRef } from 'vue'
import { api } from './client'
import ProviderDecision from './ProviderDecision.vue'

const props = defineProps<{ item: Run['speech'][number], run: Run, busy: boolean }>()
const emit = defineEmits<{ work: [task: () => Promise<void>], display: [state: Run], connect: [] }>()
const { run, item } = props
const { alias, outputs } = item
const { revision, runId, requestId, projectId } = run
const cursor = { revision, runId, requestId }
const choices = (run.candidates[alias] ?? []).filter(c => c.tool === '@runwove/minimax-speech')
const selected = run.toolPins[alias]?.connection
const authorized = run.bindings[alias] === '@runwove/minimax-speech'
const sources = run.artifacts.filter(a => a.status === 'approved' && a.mimeType.startsWith('text/'))
const from = ref(sources[0]?.id)
const id = ref(outputs[0]?.id)
const text = ref('')
const plan = shallowRef<BindingPlan>()
const sample = shallowRef<SpeechPlan>()
const voice = ref(String(run.config.voiceId ?? ''))
const ready = computed(() => authorized && (!item.stage || item.stage === run.stageId) && !run.pending && outputs.length && sources.length && run.config.voiceId)
const url = `providers/${projectId}/`

function post<T>(action: string, data: object) {
  return api<T>(url + action, {
    method: 'POST',
    body: JSON.stringify({
      alias,
      ...cursor,
      ...data,
    }),
  })
}

function offer(connection?: string) {
  emit('work', async () => {
    sample.value = undefined
    plan.value = await post('bind', { connection })
  })
}

function apply(action: string, data: object) {
  emit('work', async () => {
    try {
      emit('display', await post<Run>(action, data))
    }
    catch (error) {
      sample.value = plan.value = undefined
      emit('display', await api<Run>(`projects/${projectId}`))
      throw error
    }
  })
}

function preview() {
  emit('work', async () => {
    plan.value = undefined
    sample.value = await post('sample', { text: text.value, from: from.value, id: id.value })
  })
}

function submit(activated: boolean) {
  const { id, from, input, planId } = sample.value!
  apply('sample', {
    id,
    from,
    text: input.text,
    allow: planId,
    activated,
  })
}
</script>

<template>
  <details class="speech" :open="!!run.unresolved || item.stage === run.stageId">
    <summary>
      <span class="inline-flex gap-2 items-center align-middle"><AudioLines />配音服务 · {{ authorized ? 'MiniMax 已授权' : '待配置' }}</span>
    </summary>
    <div v-if="run.unresolved" class="grid gap-3 mt-3">
      <p>试音结果需核对 · {{ run.unresolved.status }} · {{ run.unresolved.output }}</p>
      <p v-if="run.unresolved.usage">
        服务返回 {{ run.unresolved.usage.characters }} 个计费字符，{{ run.unresolved.usage.voices }} 个计费音色。
      </p>
      <p>请核对 MiniMax 账单和本机音频。解除等待不会重发请求或通过音频。</p>
      <button :disabled="busy" @click="apply('sample', { acknowledge: run.unresolved.planId })">
        已核对服务记录，解除等待
      </button>
    </div>
    <div v-else class="grid gap-3 mt-3">
      <p v-if="run.pending">
        请先审阅当前产物。
      </p>
      <template v-else>
        <div v-if="!sample && !plan" class="flex gap-2 flex-wrap items-center">
          <template v-for="choice in choices" :key="choice.connection">
            <button v-if="!authorized || choice.connection !== selected" :disabled="busy" @click="offer(choice.connection)">
              查看授权 · MiniMax {{ choice.connection?.slice(0, 8) }}
            </button>
          </template>
          <button v-if="authorized" :disabled="busy" @click="apply('revoke', { connection: selected })">
            撤销本项目授权 · {{ selected?.slice(0, 8) }}
          </button>
          <button :disabled="busy" @click="emit('connect')">
            管理服务连接
          </button>
        </div>
        <ProviderDecision v-if="plan" :key="plan.planId" :plan="plan" :busy="busy" @cancel="plan = undefined" @confirm="apply('bind', { connection: plan.offer.connection, allow: plan.planId })" />
        <template v-else-if="authorized && !sample">
          <div v-if="'voiceMode' in run.config" class="flex flex-wrap gap-2 items-end">
            <label>已激活的音色 ID<input v-model.trim="voice" maxlength="256"></label>
            <button :disabled="busy || !voice || voice === run.config.voiceId" @click="apply('voice', { voice })">
              更新音色
            </button>
          </div>
          <template v-if="ready">
            <label>已审文稿<select v-model="from"><option v-for="a in sources" :key="a.revision" :value="a.id">{{ a.path }} · 修订 {{ a.revision }}</option></select></label>
            <label>试音产物<select v-model="id"><option v-for="a in outputs" :key="a.id" :value="a.id">{{ a.title ?? a.id }}</option></select></label>
            <label>单行试音原文<input v-model="text" maxlength="300" placeholder="从已通过的文稿中选取最多 300 字符"></label>
            <button :disabled="busy || !text.trim() || voice !== run.config.voiceId" @click="preview">
              预览试音与费用
            </button>
          </template>
          <small v-else>进入配音阶段后，使用已审核的文稿和已激活的音色试音。</small>
        </template>
        <ProviderDecision v-if="sample" :key="sample.planId" :plan="sample" :busy="busy" @cancel="sample = undefined" @confirm="submit" />
      </template>
    </div>
  </details>
</template>

<style scoped>
.speech { padding: 15px 18px; background: #f7f7f2; border-radius: 12px; margin: 14px 0 }
.speech > div { max-width: 720px }
</style>
