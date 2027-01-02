<script setup lang="ts">
import type { BindingPlan, SpeechPlan } from './client'
import { computed, ref } from 'vue'

const props = defineProps<{ plan: BindingPlan | SpeechPlan, busy: boolean }>()
const emit = defineEmits<{ confirm: [activated: boolean], cancel: [] }>()
const activated = ref(false)
const tool = computed(() => 'offer' in props.plan
  ? props.plan.offer
  : props.plan.input.binding)
</script>

<template>
  <div class="decision">
    <div v-if="'input' in plan">
      <small>将发送的原文 · {{ plan.from }} · 修订 {{ plan.sourceRevision }}</small>
      <blockquote dir="auto">
        {{ plan.input.text }}
      </blockquote>
    </div>
    <strong v-else>{{ plan.project }} · {{ plan.workflow.name }}@{{ plan.workflow.version }}</strong>
    <dl>
      <template v-if="'offer' in plan && plan.workflow.registry">
        <dt>工作流来源</dt><dd>@{{ plan.workflow.registry.author }} · {{ plan.workflow.registry.origin }}</dd>
      </template>
      <dt>服务</dt><dd>MiniMax · {{ tool.model }}</dd>
      <dt>连接</dt><dd>{{ tool.connection }}</dd>
      <dt>接收方</dt><dd>{{ 'offer' in plan ? plan.destination : plan.quote.destination }}</dd>
      <template v-if="'offer' in plan">
        <dt>能力</dt><dd>{{ plan.alias }}</dd>
        <dt>工具</dt><dd>{{ tool.tool }}@{{ tool.version }}</dd>
      </template>
      <template v-else>
        <dt>音色</dt><dd>{{ plan.input.voice }} · {{ plan.input.speed }}×</dd>
        <dt>试音产物</dt><dd>{{ plan.id }}</dd>
        <dt>合成费估算</dt><dd class="price">
          ¥{{ (plan.quote.maximumMicros / 1000000).toFixed(6) }}
        </dd>
      </template>
    </dl>
    <template v-if="'offer' in plan">
      <p>仅授权此项目使用所选连接。此操作不发送文稿，付费试音需另行确认。</p>
      <p v-if="plan.previous && plan.previous.connection !== tool.connection" role="alert">
        切换连接将使相关阶段和下游产物待复核。
      </p>
    </template>
    <template v-else>
      <p>按已激活音色估算上限，无法限制服务商实际扣款。首次使用新音色可能另收激活费，请先在 MiniMax 核对。</p>
      <label><input v-model="activated" type="checkbox" :disabled="busy">确认该音色已激活，且有权使用</label>
    </template>
    <div class="actions">
      <button :disabled="busy" @click="emit('cancel')">
        取消
      </button>
      <button class="primary" :disabled="busy || ('input' in plan && !activated)" @click="emit('confirm', activated)">
        {{ busy ? '正在处理…' : 'offer' in plan ? '授权当前项目' : '确认发送原文并付费试音' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.decision { display: grid; gap: 16px; min-width: 0 }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); margin: 0; gap: 8px 16px; font-size: 13px }
dt, p { color: #62685e }
dd { margin: 0; unicode-bidi: isolate }
.price { font-weight: 650; color: #a23b19; font-variant-numeric: tabular-nums }
p { font-size: 13px; line-height: 1.65 }
blockquote { margin: 8px 0 0; background: #f5f5f0; border-left: 3px solid var(--accent); border-radius: 2px 9px 9px 2px; padding: 14px 17px; white-space: pre-wrap; font-size: 16px; unicode-bidi: plaintext }
.actions, label { display: flex; align-items: center; gap: 9px }
label input[type=checkbox] { width: 16px; height: 16px; margin: 0; accent-color: var(--accent) }
.actions { justify-content: flex-end; flex-wrap: wrap }
</style>
