<script setup lang="ts">
import type { Run } from './client'

type Receipt = Pick<NonNullable<Run['unresolved']>, 'status' | 'startedAt' | 'quote' | 'output' | 'usage' | 'reviewUsage'>
defineProps<{ receipt: Receipt, busy: boolean, cancellable?: boolean }>()
defineEmits<{ confirm: [], cancel: [] }>()
const descriptions = {
  unknown: '没有收到完整结果，服务商可能已计费。',
  incompatible: '已保留音频，但时长或时间戳不符合要求。',
  received: '已收到音频，但项目未完成登记。',
}
</script>

<template>
  <div class="decision">
    <strong>{{ receipt.reviewUsage ? '已保留音频，请核实服务用量和费用。' : descriptions[receipt.status] }}</strong>
    <dl>
      <template v-if="receipt.startedAt">
        <dt>请求时间</dt><dd>{{ new Date(receipt.startedAt).toLocaleString() }}</dd>
      </template>
      <dt>接收方</dt><dd>{{ receipt.quote.destination }}</dd>
      <dt>原估算</dt><dd>{{ receipt.quote.currency }} {{ (receipt.quote.maximumMicros / 1000000).toFixed(6) }}</dd>
      <dt>服务用量</dt><dd>{{ receipt.usage ? `${receipt.usage.characters} 个计费字符，${receipt.usage.voices} 个计费音色` : '未返回' }}</dd>
      <dt>目标文件</dt><dd><bdi>{{ receipt.output }}</bdi></dd>
    </dl>
    <p>请核对 MiniMax 账单和本机文件。解除等待会保留回执，不会重发请求或通过音频。结果仍不确定时请保留等待。</p>
    <div class="actions">
      <button v-if="cancellable" :disabled="busy" @click="$emit('cancel')">
        保留等待
      </button>
      <button class="primary" :disabled="busy" @click="$emit('confirm')">
        已核对服务记录，解除等待
      </button>
    </div>
  </div>
</template>

<style scoped>
.decision { display: grid; gap: 16px; min-width: 0 }
strong { color: #934518 }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); margin: 0; gap: 8px 16px; font-size: 13px }
dt, p { color: #62685e }
dd { margin: 0; unicode-bidi: isolate }
p { font-size: 13px; line-height: 1.65 }
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 9px }
</style>
