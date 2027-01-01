<script setup lang="ts">
import type { Finding, inspectDraft } from '@runwove/runtime-local'
import { ArrowDown, ArrowUpRight, CircleCheck, CircleDot, FileCode2, ListTree, Terminal } from '@lucide/vue'
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { api, size } from './client'
import Setup from './Setup.vue'

interface Report {
  version: number
  home: string
  root: string
  draft?: Awaited<ReturnType<typeof inspectDraft>>
  error?: string
  logs: { time: string, message: string }[]
}

const props = defineProps<{ busy: boolean, refreshKey: number }>()
const emit = defineEmits<{ start: [data: object] }>()
const report = shallowRef<Report>()
const error = ref('')
const selected = ref('')
// Keep form input through syntax errors and edits that leave the field definitions unchanged.
const draft = shallowRef<Report['draft']>()
const formKey = computed(() => JSON.stringify([draft.value?.manifest.name, draft.value?.manifest.inputs, draft.value?.manifest.config]))
const stage = computed(() => draft.value?.stages.find(s => s.id === selected.value))
const artifacts = computed(() => Object.entries(draft.value?.manifest.artifacts ?? {})
  .filter(([, item]) => !item.stage || item.stage === selected.value))
const findings = shallowRef<Finding[]>([])
const checkError = ref('')
const form = shallowRef<object>()
watch(formKey, () => {
  form.value = undefined
  findings.value = draft.value?.diagnostics.findings ?? []
  checkError.value = ''
})
watch([
  form,
  selected,
  () => report.value?.draft?.plan.planId,
], ([values, stage, planId], _, onCleanup) => {
  if (!planId || !stage || !draft.value)
    return
  const { inputs, config } = draft.value
  const body = JSON.stringify({
    ...values ?? { inputs, config },
    stage,
    planId,
  })
  const controller = new AbortController()
  const timeout = window.setTimeout(async () => {
    try {
      const report = await api<{ findings: Finding[] }>('dev/check', { method: 'POST', body, signal: controller.signal })
      if (!controller.signal.aborted) {
        findings.value = report.findings
        checkError.value = ''
      }
    }
    catch (err) {
      if (!controller.signal.aborted)
        checkError.value = (err as Error).message
    }
  }, 250)
  onCleanup(() => {
    window.clearTimeout(timeout)
    controller.abort()
  })
})
const activeFindings = computed(() => findings.value.filter(f => !f.stage || f.stage === selected.value))

let timer: number
let checking = false
let refresh = false
async function inspect() {
  if (checking || (document.hidden && !refresh))
    return
  checking = true
  try {
    const query = refresh
      ? '?refresh=1'
      : `?since=${report.value?.version ?? 0}`
    refresh = false
    const next = await api<Report>(`dev${query}`)
    error.value = ''
    if (next.version !== report.value?.version) {
      report.value = next
      if (next.draft) {
        draft.value = next.draft
        if (!stage.value)
          selected.value = next.draft.diagnostics.stage
      }
      else {
        checkError.value = ''
      }
    }
  }
  catch (err) {
    error.value = (err as Error).message
  }
  finally {
    checking = false
  }
}
watch(() => props.refreshKey, () => {
  refresh = true
  inspect()
})
onMounted(() => {
  inspect()
  timer = window.setInterval(inspect, 1200)
})
onUnmounted(() => window.clearInterval(timer))

function launch(input: object) {
  if (report.value?.draft && draft.value && stage.value)
    emit('start', { ...input, planId: draft.value.plan.planId, stage: selected.value })
}
</script>

<template>
  <p v-if="error" role="alert">
    {{ error }}
  </p>
  <template v-if="report">
    <div class="flex items-center gap-3 flex-wrap">
      <h1>{{ draft?.manifest.title || draft?.manifest.name || '工作流调试' }}</h1>
      <span v-if="report.draft" class="badge"><CircleCheck />结构校验通过</span>
      <span v-else class="badge amber">等待修复</span>
    </div>
    <p class="meta">
      {{ report.root }} · 自动检查文件变化
    </p>
    <p v-if="report.error" role="alert">
      {{ report.error }}{{ draft ? '。以下保留上次通过校验的内容，修复后可继续。' : '' }}
    </p>
    <div v-if="draft && stage" class="workspace">
      <div class="grid gap-4 min-w-0">
        <section class="panel">
          <h2><ListTree />阶段调试</h2>
          <div class="stages">
            <button v-for="s in draft.stages" :key="s.id" :aria-pressed="s.id === selected" @click="selected = s.id">
              <CircleDot />{{ s.id }}
            </button>
          </div>
          <p class="directions">
            {{ stage.instructions }}
          </p>
          <div class="io">
            <div>
              <b><ArrowDown />输入与配置</b>
              <template v-for="[group, fields] in [['inputs', draft.manifest.inputs], ['config', draft.manifest.config]] as const" :key="group">
                <template v-for="(field, key) in fields" :key="key">
                  <p v-if="!field.stage || field.stage === selected">
                    {{ field.title }} <code>{{ key }}</code>
                  </p>
                </template>
              </template>
            </div>
            <div>
              <b><ArrowUpRight />预期产物</b>
              <p v-for="[key, item] in artifacts" :key="key">
                {{ item.title }} <code>{{ key }} · {{ item.type }}</code>
              </p>
              <p v-if="!artifacts.length">
                无声明
              </p>
            </div>
          </div>
          <div class="checks">
            <p v-if="checkError" role="alert">
              {{ checkError }}
            </p>
            <p v-else-if="!activeFindings.length" class="ok">
              当前阶段未发现缺项
            </p>
            <p v-for="item in activeFindings" :key="item.field">
              {{ item.severity === 'optional' ? '可选' : '需补充' }} · {{ item.message }} <code>{{ item.field }}</code>
            </p>
          </div>
        </section>
        <section class="panel">
          <h2><FileCode2 />工作流包 <small>{{ draft.plan.files.length }} 个文件 · {{ size(draft.plan.bytes) }}</small></h2>
          <p>{{ draft.manifest.name }} · {{ draft.manifest.version || '未指定版本' }} · {{ draft.plan.workflow.digest.slice(0, 10) }}</p>
          <ul>
            <li v-for="path in draft.plan.files" :key="path">
              {{ path }}
            </li>
          </ul>
          <b>请求的权限</b>
          <p>{{ draft.plan.permissions.requested.join('、') || '无' }}</p>
          <details><summary>完整安装计划</summary><pre>{{ JSON.stringify(draft.plan, null, 2) }}</pre></details>
        </section>
      </div>
      <section class="panel">
        <h2>新建调试项目</h2>
        <p class="hint">
          从 {{ stage.id }} 开始。快照和产物保存在独立的调试目录，源文件变更不会改写旧项目。
        </p>
        <Setup :key="formKey" :manifest="draft.manifest" :initial="draft" :busy="busy || !!error || !!checkError || !report.draft" @check="value => form = value" @start="launch" />
      </section>
    </div>
    <section class="panel logs">
      <h2><Terminal />调试日志</h2>
      <p v-for="(entry, i) in report.logs" :key="i">
        <time>{{ new Date(entry.time).toLocaleTimeString() }}</time>{{ entry.message }}
      </p>
      <small>CLI 和 MCP 连接此调试目录时使用 RUNWOVE_HOME={{ report.home }}</small>
    </section>
  </template>
  <p v-else-if="!error">
    正在加载工作流…
  </p>
</template>

<style scoped>
.panel { border-radius: 15px; background: white; border: 1px solid var(--line); padding: 23px; min-width: 0 }
.panel h2, .io b { display: flex; align-items: center; gap: 8px; margin-bottom: 14px }
.panel h2 small { margin: 0 0 0 auto; font-weight: 400 }
.panel p { font-size: 13px; line-height: 1.8 }
.stages { display: flex; gap: 6px; flex-wrap: wrap; margin: 20px 0 }
.stages button { border-radius: 8px; padding: 7px 11px }
.stages button[aria-pressed=true] { color: var(--accent); background: #fff4ea; border-color: #f6cbb3 }
.panel .directions { font-size: 15px; color: #33362e; white-space: pre-wrap }
.io { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 22px; background: #f6f6f2; border-radius: 10px; padding: 19px }
.io b { margin-bottom: 7px }
.checks, .hint, .panel details { margin-top: 15px }
.checks p:not(.ok) { color: #99540d }
code { font-size: 12px; margin-left: 6px }
.hint { margin-bottom: 18px }
ul { padding-left: 20px }
pre { max-height: 340px; overflow: auto; font-size: 12px; white-space: pre-wrap }
.logs { margin-top: 18px }
.logs time { font-family: monospace; margin-right: 12px }
.logs small { margin-top: 12px }
@media (max-width: 620px) {
  .io { grid-template-columns: 1fr }
  .panel { padding: 16px }
}
</style>
