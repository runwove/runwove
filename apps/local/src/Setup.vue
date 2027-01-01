<script setup lang="ts">
import type { Manifest } from './client'
import { ArrowRight } from '@lucide/vue'
import { ref, watch } from 'vue'

const props = defineProps<{ manifest: Manifest, busy: boolean, initial?: { inputs: Record<string, unknown>, config: Record<string, unknown> } }>()
const emit = defineEmits<{ start: [options: Fields & { title: string }], check: [fields: Fields] }>()
interface Fields {
  inputs: Record<string, unknown>
  config: Record<string, unknown>
}
const title = ref('')
const groups = (['inputs', 'config'] as const).map((group) => {
  return {
    group,
    fields: Object.entries(props.manifest[group] ?? {}).filter(([, item]) => !['provider', 'credential', 'secret'].includes(item.type)),
  }
})
const values = ref<Record<string, string>>({})
const invalid = ref('')
for (const { group, fields } of groups) {
  for (const [key, item] of fields) {
    const value = props.initial?.[group][key] ?? item.default
    values.value[`${group}.${key}`] = value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value)
  }
}

function enabled(conditions?: Record<string, unknown>) {
  return Object.entries(conditions ?? {}).every(([key, value]) => values.value[`config.${key}`] === String(value))
}

function parameters() {
  const data: Fields = { inputs: {}, config: {} }
  invalid.value = ''
  for (const { group, fields } of groups) {
    for (const [key, item] of fields) {
      const value = values.value[`${group}.${key}`]
      if (!value || !enabled(item.requiredWhen))
        continue
      try {
        data[group][key] = [
          'number',
          'integer',
          'array',
          'object',
          'boolean',
        ].includes(item.type)
          ? JSON.parse(value)
          : value
      }
      catch {
        invalid.value = `${item.title} 格式不正确`
        return
      }
    }
  }
  return data
}

if (props.initial) {
  watch(values, () => {
    const data = parameters()
    if (data)
      emit('check', data)
  }, { deep: true })
}

function submit() {
  const data = parameters()
  if (data)
    emit('start', { ...data, title: title.value })
}
</script>

<template>
  <form class="grid gap-4" @submit.prevent="submit">
    <label>项目名称<input v-model.trim="title" maxlength="72" placeholder="为这次创作起个名字" required></label>
    <template v-for="{ group, fields } in groups" :key="group">
      <label v-for="[key, item] in fields" v-show="enabled(item.requiredWhen)" :key="key">
        {{ item.title }}{{ item.required ? ' *' : '' }}
        <small v-if="item.requiredWhen">可在 {{ item.stage ?? '后续' }} 阶段补充</small>
        <select v-if="item.enum || item.type === 'boolean'" v-model="values[`${group}.${key}`]" :required="item.required">
          <option value="">未设置</option>
          <option v-for="v in item.enum ?? [true, false]" :key="String(v)" :value="String(v)">{{ v }}</option>
        </select>
        <input v-else v-model="values[`${group}.${key}`]" :required="item.required" :placeholder="item.description ?? item.type">
      </label>
    </template>
    <small v-if="manifest.name === 'video-production'">选择 none 跳过配音。synthesize 可在项目中单独授权 MiniMax，使用已激活的音色。</small>
    <small>仅填写普通参数。请勿在此输入密钥或账号凭据。</small>
    <p v-if="invalid" role="alert">
      {{ invalid }}
    </p>
    <button class="primary" :disabled="busy">
      {{ initial ? '安装快照并开始调试' : '创建项目' }} <ArrowRight />
    </button>
  </form>
</template>
