<script setup lang="ts">
import type { Artifact, Run } from './client'
import { Check, Download, File, Undo2 } from '@lucide/vue'
import { ref, watch } from 'vue'
import { request, size } from './client'

const props = defineProps<{ run: Run, item: Artifact, busy: boolean }>()
const emit = defineEmits<{ approve: [], reject: [] }>()
const url = ref('')
const content = ref('')
const error = ref('')
const loaded = ref(false)

watch([
  () => props.run.runId,
  () => props.item.revision,
  () => props.run.artifactIssues.find(issue => issue.revision === props.item.revision)?.snapshot,
], async ([, , snapshot], __, onCleanup) => {
  const { item, run } = props
  const controller = new AbortController()
  url.value = content.value = error.value = ''
  loaded.value = false
  if (snapshot && snapshot !== 'ok') {
    error.value = '暂时无法预览此修订，请先恢复审阅快照。'
    return
  }
  let objectURL = ''
  onCleanup(() => {
    controller.abort()
    if (objectURL)
      URL.revokeObjectURL(objectURL)
  })
  try {
    const path = `projects/${run.projectId}/${run.runId}/${item.id}/${item.revision}`
    const response = await request(path, { signal: controller.signal })
    const data = await response.blob()
    const text = item.mimeType.startsWith('text/')
      ? await data.slice(0, 262144).text()
      : ''
    if (controller.signal.aborted)
      return
    content.value = text
    objectURL = URL.createObjectURL(data.slice(0, data.size, /^(?:video\/(?:mp4|webm)|image\/(?:jpeg|png|webp)|audio\/(?:wav|mpeg))$/.test(item.mimeType)
      ? item.mimeType
      : 'application/octet-stream'))
    url.value = objectURL
    loaded.value = true
  }
  catch (err) {
    if (!controller.signal.aborted)
      error.value = (err as Error).message
  }
}, { immediate: true })
</script>

<template>
  <section class="preview">
    <div v-if="!loaded" class="canvas">
      {{ error || '正在校验本地快照…' }}
    </div>
    <article v-else-if="item.mimeType.startsWith('text/')" class="document">
      {{ content }}
      <small v-if="item.size > 262144">仅显示前 256 KiB，请另存后查看全文。</small>
    </article>
    <div v-else class="canvas">
      <video v-if="item.mimeType.startsWith('video/')" :src="url" controls playsinline />
      <audio v-else-if="item.mimeType.startsWith('audio/')" :src="url" controls />
      <img v-else-if="item.mimeType.startsWith('image/')" :src="url" :alt="item.path">
      <div v-else class="flex items-center gap-2">
        <File />请另存文件后查看
      </div>
    </div>
    <footer class="flex items-center gap-3 flex-wrap">
      <div class="flex-1 min-w-0">
        <strong>{{ item.path }}</strong>
        <small>修订 {{ item.revision }} · {{ size(item.size) }}</small>
      </div>
      <a v-if="url" class="button" :href="url" :download="item.path.split('/').at(-1)" title="另存到本机" aria-label="另存到本机"><Download /></a>
      <div v-if="item.status === 'pending' && run.status === 'waiting_user'" class="flex gap-2 actions">
        <button :disabled="busy || !loaded" @click="emit('reject')">
          <Undo2 />退回修改
        </button>
        <button class="primary" :disabled="busy || !loaded || !!run.artifactIssues.length" @click="emit('approve')">
          <Check />确认通过
        </button>
      </div>
    </footer>
  </section>
</template>
