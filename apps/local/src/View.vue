<script setup lang="ts">
import type { openView } from '@runwove/runtime-local'
import { Check, CircleCheck, FolderLock, SlidersHorizontal } from '@lucide/vue'
import { onMounted, onUnmounted, reactive, ref, shallowRef } from 'vue'
import { api, request } from './client'

type Info = Awaited<ReturnType<typeof openView>>['info']
const info = shallowRef<Info>()
const values = reactive<Record<string, string | number | boolean | undefined>>(Object.create(null))
const media = reactive<Record<string, string>>(Object.create(null))
const error = ref('')
const finished = ref('')
const busy = ref(false)
const controller = new AbortController()

async function preview(artifact: string, mime: string) {
  if (!/^(?:image\/(?:png|jpeg|webp)|video\/(?:mp4|webm)|audio\/(?:wav|mpeg))$/.test(mime))
    throw new Error('不支持的预览格式')
  const response = await request(`view/media/${artifact}`, { signal: controller.signal })
  const blob = await response.blob()
  if (!controller.signal.aborted)
    media[artifact] = URL.createObjectURL(blob.slice(0, blob.size, mime))
}

function cleanup() {
  controller.abort()
  for (const url of Object.values(media))
    URL.revokeObjectURL(url)
}
onUnmounted(cleanup)

onMounted(async () => {
  try {
    const data = await api<Info>('view')
    const previews = new Map<string, string>()
    for (const item of data.controls) {
      if (item.type === 'preview') {
        if (item.mime)
          previews.set(item.artifact, item.mime)
        continue
      }
      const value = item.value
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
        values[item.field] = value
      else if (item.type === 'slider')
        values[item.field] = item.minimum
      else if (item.type === 'toggle')
        values[item.field] = false
    }
    info.value = data
    for (const [id, mime] of previews)
      await preview(id, mime)
  }
  catch (e) {
    if (!controller.signal.aborted)
      error.value = (e as Error).message
  }
})

async function finish(action: 'submit' | 'cancel') {
  if (busy.value)
    return
  busy.value = true
  error.value = ''
  try {
    await api(`view/${action}`, {
      method: 'POST',
      body: action === 'submit'
        ? JSON.stringify(values)
        : undefined,
    })
    finished.value = action === 'submit'
      ? '已保存到当前项目'
      : '本次交互已结束'
    cleanup()
    sessionStorage.removeItem('local-token')
  }
  catch (e) {
    error.value = e instanceof TypeError
      ? '连接已结束，请回到工作台核对当前进度。'
      : (e as Error).message
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="view">
    <div class="logo">
      <SlidersHorizontal />Runwove <span>本机交互</span>
    </div>
    <section v-if="finished" class="done">
      <CircleCheck />
      <h1>{{ finished }}</h1>
      <p>可以关闭此页，回到原来的 AI 会话。</p>
    </section>
    <form v-else-if="info" @submit.prevent="finish('submit')">
      <div class="heading">
        <small>{{ info.workflow }} · v{{ info.version }}</small>
        <h1>{{ info.title }}</h1>
        <p>此界面由工作流作者定义。请勿填写密钥、密码或验证码。</p>
      </div>
      <fieldset :disabled="busy">
        <template v-for="(item, i) in info.controls" :key="i">
          <div v-if="item.type === 'preview'" class="media">
            <b>{{ item.label }}</b>
            <small v-if="!item.mime">暂无可预览的版本</small>
            <small v-else-if="!media[item.artifact]">正在校验本机快照…</small>
            <video v-else-if="item.mime.startsWith('video/')" :src="media[item.artifact]" controls playsinline />
            <audio v-else-if="item.mime.startsWith('audio/')" :src="media[item.artifact]" controls />
            <img v-else :src="media[item.artifact]" :alt="item.label">
          </div>
          <label v-else>
            <span>{{ item.label }}{{ item.required ? ' *' : '' }}
              <output v-if="item.type === 'slider'">{{ values[item.field] }}</output>
              <input v-if="item.type === 'toggle'" v-model="values[item.field]" type="checkbox" role="switch">
            </span>
            <select v-if="item.choices" v-model="values[item.field]" :required="item.required">
              <option disabled :value="undefined">{{ item.choices.length ? '请选择' : '暂无已审阅的文件' }}</option>
              <option v-for="choice in item.choices" :key="String(choice)" :value="choice">{{ choice }}</option>
            </select>
            <input v-else-if="item.type === 'slider'" v-model.number="values[item.field]" type="range" :min="item.minimum" :max="item.maximum" :step="item.step">
            <textarea v-else-if="item.type === 'textarea'" :value="String(values[item.field] ?? '')" rows="3" :required="item.required" @input="values[item.field] = ($event.target as HTMLTextAreaElement).value" />
            <input v-else-if="item.type === 'text'" v-model="values[item.field]" autocomplete="off" :required="item.required">
          </label>
        </template>
      </fieldset>
      <p v-if="error" role="alert">
        {{ error }}
      </p>
      <footer>
        <button type="button" :disabled="busy" @click="finish('cancel')">
          {{ info.editable ? '取消' : '关闭' }}
        </button>
        <button v-if="info.editable" type="submit" class="primary" :disabled="busy">
          <Check />保存并返回会话
        </button>
      </footer>
    </form>
    <p v-else-if="error" role="alert">
      {{ error }}
    </p>
    <p v-else>
      正在加载界面…
    </p>
    <small v-if="!finished" class="hint"><FolderLock />仅本次交互有效 · 10 分钟后过期</small>
  </main>
</template>

<style scoped>
.view { width: min(92%, 564px); margin: clamp(18px, 6vh, 72px) auto; --pad: clamp(18px, 4vw, 30px) }
.logo, .hint, footer, label span { display: flex; align-items: center; gap: 9px }
.logo { margin: 0 0 18px 3px; font-size: 19px; font-weight: 680; letter-spacing: -.5px }
.logo svg { color: white; padding: 6px; background: var(--accent); width: 30px; height: 30px; border-radius: 9px }
.logo span { font-size: 13px; font-weight: 450; color: var(--muted); border-left: 1px solid var(--line); margin-left: 4px; padding-left: 13px }
form, .done { border: 1px solid var(--line); background: white; border-radius: 18px; box-shadow: 0 9px 35px #33392708; overflow: hidden }
.heading, fieldset { padding: var(--pad) }
.heading { background: linear-gradient(115deg, #fff6ee, #fffdfb); border-bottom: 1px solid #f2e9df }
.heading small { color: #a74720; font-weight: 560; margin: 0 0 7px }
h1 { font-size: 24px }
p { font-size: 13px; margin-top: 8px }
fieldset { min-width: 0; display: grid; gap: 20px; border: none; margin: 0 }
label span { font-size: 14px; justify-content: space-between }
textarea { margin-bottom: 0 }
input[type=range], input[type=checkbox] { padding: 0; accent-color: var(--accent); cursor: pointer }
input[type=checkbox] { width: 19px; height: 19px; margin: 0 }
output { color: #a6441e; font-variant-numeric: tabular-nums; padding: 1px 9px; border-radius: 6px; background: #fff1e6 }
footer { justify-content: flex-end; border-top: 1px solid var(--line); padding: 17px var(--pad) }
.hint { justify-content: center; margin: 16px auto }
.media { min-width: 0 }
img, video, audio { margin-top: 8px; border-radius: 9px; width: 100%; max-height: 38dvh; object-fit: contain }
[role=alert] { margin: 0 var(--pad) 14px }
.done { padding: 48px 24px; text-align: center }
.done svg { color: #377058; width: 42px; height: 42px; margin-bottom: 14px }
</style>
