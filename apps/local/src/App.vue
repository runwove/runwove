<script setup lang="ts">
import type { Artifact, Environment, Library, Manifest, Plan, Project, Run } from './client'
import { ArrowRight, Braces, Check, ChevronRight, CircleCheck, CircleDashed, Clock3, FileText, Film, Folder, FolderOpen, KeyRound, Layers, Monitor, PackageOpen, Pause, Play, Plus, RefreshCw, Undo2, Upload, X } from '@lucide/vue'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { computed, defineAsyncComponent, onMounted, ref, shallowRef } from 'vue'
import { api, size } from './client'
import Preview from './Preview.vue'
import Setup from './Setup.vue'

const Providers = defineAsyncComponent(() => import('./Providers.vue'))
const Speech = defineAsyncComponent(() => import('./Speech.vue'))
const Developer = defineAsyncComponent(() => import('./Developer.vue'))
const refreshKey = ref(0)
const displayKey = ref(0)
const library = shallowRef<Library>({ projects: [], workflows: [] })
const run = shallowRef<Run>()
const project = ref<Project>()
const selected = ref<Artifact>()
const screen = ref<'projects' | 'workflows' | 'dev' | 'providers'>('providers')
const modal = ref<'review' | 'install' | 'setup' | 'environment'>()
const dependencies = shallowRef<Extract<Environment, { ready: false }>>()
const plan = shallowRef<Plan>()
const source = ref('')
const manifest = shallowRef<Manifest>()
const workflow = shallowRef<Library['workflows'][number]>()
const feedback = ref('')
const busy = ref(false)
const error = ref('')
const connected = ref(false)
const file = ref<HTMLInputElement>()
const active = computed(() => library.value.projects.filter(p => p.available && p.digest))
const labels: Record<string, string> = {
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已取消',
  waiting_host: '等待工作台',
  waiting_user: '需要处理',
}
const statuses = {
  pending: '待审阅',
  approved: '已通过',
  stale: '已失效',
  rejected: '已退回',
}
const statusLabel = computed(() => run.value?.pending && run.value.status === 'waiting_user'
  ? '待审阅'
  : labels[run.value?.status ?? ''])
const stageNames: Record<string, string> = {
  script: '文稿',
  storyboard: '分镜',
  render: '渲染',
  narration: '配音',
}

async function work(fn: () => Promise<void>) {
  if (busy.value)
    return
  busy.value = true
  error.value = ''
  try {
    await fn()
  }
  catch (e) {
    error.value = (e as Error).message
  }
  finally {
    busy.value = false
  }
}

async function index() {
  library.value = await api<Library>('library')
  connected.value = true
}

function display(state: Run) {
  displayKey.value++
  run.value = state
  selected.value = state.pending ?? state.artifacts.at(-1)
}

async function open(p: Project) {
  const state = await api<Run>(`projects/${p.projectId}`)
  project.value = p
  screen.value = 'projects'
  display(state)
  sessionStorage.setItem('project', p.projectId)
}

function navigate(to: 'projects' | 'workflows' | 'dev' | 'providers') {
  screen.value = to
  project.value = run.value = selected.value = undefined
  error.value = ''
  sessionStorage.removeItem('project')
}

function refresh(initial = false) {
  work(async () => {
    connected.value = false
    await index()
    const id = sessionStorage.getItem('project')
    const previous = active.value.find(p => p.projectId === id)
    if (previous)
      await open(previous)
    else if (initial && library.value.development)
      navigate('dev')
    else if (screen.value === 'dev' || screen.value === 'providers')
      refreshKey.value++
    else if (project.value)
      navigate('projects')
  })
}

function change(type: 'approve' | 'reject' | 'resume' | 'pause') {
  work(async () => {
    const { requestId, revision, projectId, runId } = run.value!
    const item = selected.value
    const review = item && (type === 'approve' || type === 'reject')
      ? { id: item.id, revision: item.revision }
      : undefined
    const body = JSON.stringify({
      type,
      review,
      runId,
      requestId,
      revision,
      feedback: feedback.value,
    })
    display(await api<Run>(`projects/${projectId}`, { method: 'POST', body }))
    modal.value = undefined
    feedback.value = ''
  })
}

function preview(zip?: File) {
  work(async () => {
    source.value = zip?.name ?? '内置示例 · 视频制作'
    plan.value = await api<Plan>(zip ? 'import/zip' : 'import/example', { method: 'POST', body: zip })
    modal.value = 'install'
  })
}

function choose(event: Event) {
  const target = event.target as HTMLInputElement
  if (target.files?.[0])
    preview(target.files[0])
  target.value = ''
}

function close() {
  if (modal.value === 'install' && plan.value)
    void api(`install/${plan.value.planId}`, { method: 'DELETE' }).catch(() => {})
  modal.value = undefined
  error.value = feedback.value = ''
}

async function setup(ref: string) {
  const selected = library.value.workflows.find(item => item.ref === ref)
  if (!selected)
    throw new Error('本机安装已变化，请刷新工作流列表')
  manifest.value = await api<Manifest>(`workflows/${encodeURIComponent(ref)}`)
  workflow.value = selected
  modal.value = 'setup'
}

function prepare(planId?: string) {
  work(async () => {
    const current = project.value!
    const { workflowRef, workflow: { digest } } = run.value!
    const path = `environments/${encodeURIComponent(workflowRef)}`
    const result = planId
      ? await api<Environment>(`${path}/${planId}`, { method: 'POST' })
      : await api<Environment>(path)
    if (result.ready) {
      modal.value = undefined
      await open(current)
    }
    else {
      if (result.workflow.digest !== digest)
        throw new Error('版本内容与项目不符，请先恢复原包')
      dependencies.value = result
      modal.value = 'environment'
    }
  })
}

function install() {
  work(async () => {
    const { planId, ref } = plan.value!
    await api(`install/${planId}`, { method: 'POST' })
    modal.value = undefined
    navigate('workflows')
    await index()
    await setup(ref)
  })
}

function start(data: object, draft = false) {
  work(async () => {
    const state = await api<Run>(draft ? 'dev/run' : 'projects', {
      method: 'POST',
      body: JSON.stringify(draft
        ? data
        : { ...data, ref: workflow.value!.ref, digest: workflow.value!.digest }),
    })
    modal.value = undefined
    await index()
    project.value = active.value.find(p => p.projectId === state.projectId)
    if (!project.value)
      throw new Error('已创建项目，但索引不可用。请使用 project index 重新登记')
    screen.value = 'projects'
    sessionStorage.setItem('project', state.projectId)
    display(state)
  })
}

onMounted(() => refresh(true))
</script>

<template>
  <div class="layout">
    <aside>
      <div class="brand flex items-center gap-2">
        <svg viewBox="0 0 36 36" width="34" height="34" fill="none" aria-hidden="true">
          <rect width="36" height="36" rx="10" fill="#dd592d" />
          <path d="M6 12l6 13 7-15 6 13 5-11M8 9l5 10M23 10l3 6" stroke="white" stroke-width="2.7" stroke-linejoin="round" stroke-linecap="round" />
        </svg>
        Runwove
      </div>
      <nav>
        <button :class="{ current: screen === 'providers' }" :disabled="busy" @click="navigate('providers')">
          <KeyRound />服务连接
        </button>
        <button v-if="library.development" :class="{ current: screen === 'dev' }" :disabled="busy" @click="navigate('dev')">
          <Braces />调试
        </button>
        <button :class="{ current: screen === 'projects' }" :disabled="busy" @click="navigate('projects')">
          <FolderOpen />本地项目<span>{{ library.projects.length }}</span>
        </button>
        <button :class="{ current: screen === 'workflows' }" :disabled="busy" @click="navigate('workflows')">
          <Layers />工作流<span>{{ library.workflows.length }}</span>
        </button>
      </nav>
      <div v-if="active.length" class="shortcuts">
        <small>项目快捷方式</small>
        <button v-for="p in active.slice(0, 8)" :key="p.root" :class="{ chosen: project?.root === p.root }" :disabled="busy" @click="work(() => open(p))">
          <Folder /><span class="truncate">{{ p.title }}</span>
        </button>
      </div>
      <div class="connection flex gap-2 items-center">
        <Monitor />{{ connected ? '本机已连接' : '等待连接' }}<i :class="{ live: connected }" />
      </div>
    </aside>
    <main>
      <header class="flex gap-2 items-center">
        <span>本机设置</span><ChevronRight />{{ screen === 'providers' ? '服务连接' : screen === 'dev' ? '工作流调试' : screen === 'projects' ? '本地项目' : '工作流' }}
        <button class="ml-auto" :disabled="busy" aria-label="刷新" title="刷新本地状态" @click="refresh()">
          <RefreshCw :class="{ 'animate-spin': busy }" />
        </button>
      </header>
      <div class="page">
        <p v-if="error && !modal" role="alert">
          {{ error }}
        </p>
        <Providers v-if="screen === 'providers'" :key="refreshKey" />
        <Developer v-else-if="screen === 'dev'" :busy="busy" :refresh-key="refreshKey" @start="data => start(data, true)" />
        <template v-else-if="project && run">
          <div class="flex gap-3 items-center flex-wrap">
            <h1>{{ project.title }}</h1>
            <span class="badge" :class="{ amber: run.status === 'waiting_user' }"><Clock3 />{{ statusLabel }}</span>
            <button v-if="run.status === 'paused'" class="ml-auto" :disabled="busy" @click="change('resume')">
              <Play />继续运行
            </button>
            <button v-else-if="run.status.startsWith('waiting')" class="ml-auto" :disabled="busy" @click="change('pause')">
              <Pause />暂停
            </button>
          </div>
          <p class="meta">
            {{ run.workflow.name }} <span>{{ run.workflow.version.startsWith('0.0.0-dev.h') ? `调试快照 ${run.workflow.digest.slice(0, 10)}` : `v${run.workflow.version}` }}</span> · 当前阶段 {{ stageNames[run.stageId] ?? run.stageId }}
            <span v-if="run.workflow.registry"> · @{{ run.workflow.registry.author }} · {{ run.workflow.registry.origin }}</span>
          </p>
          <p v-for="issue in run.artifactIssues" :key="issue.revision" role="alert">
            {{ issue.path }} · 修订 {{ issue.revision }}
            <template v-if="issue.repair === 'working'">
              工作文件缺失，可在工作台从审阅快照恢复。
            </template>
            <template v-else-if="issue.repair === 'snapshot'">
              审阅快照缺失，可在工作台从原文件补回。
            </template>
            <template v-else-if="issue.snapshot !== 'ok'">
              审阅快照无法校验，请检查项目备份。
            </template>
            <template v-else>
              工作文件已变更或无法读取，请核对后再登记。
            </template>
          </p>
          <p v-for="issue in run.findings.filter(f => f.severity === 'blocking')" :key="issue.field" role="alert">
            {{ issue.field }} · {{ issue.message }}
          </p>
          <div v-if="run.environment" class="meta">
            依赖已就绪 · pnpm {{ run.environment.version }}
          </div>
          <button v-else-if="run.status.startsWith('waiting') && run.findings.some(f => f.field === 'dependencies.packages')" :disabled="busy" @click="prepare()">
            <PackageOpen />查看依赖计划
          </button>
          <template v-if="run.status.startsWith('waiting')">
            <Speech v-for="item in run.speech" :key="displayKey + item.alias" :item="item" :run="run" :busy="busy" @work="work" @display="display" @connect="navigate('providers')" />
          </template>
          <details v-if="library.development" class="debug-state">
            <summary>调试记录 · 修订 {{ run.revision }} · {{ run.stageId }}</summary>
            <pre>{{ JSON.stringify({ inputs: run.inputs, config: run.config, task: run.task, findings: run.findings, artifacts: run.artifacts }, null, 2) }}</pre>
          </details>
          <div class="workspace">
            <Preview v-if="selected" :run="run" :item="selected" :busy="busy" @approve="change('approve')" @reject="modal = 'review'" />
            <div v-else class="empty">
              <FileText />
              <h2>等待首份产物</h2>
              <p>请在原来的 AI 会话中继续创作。需要在本机预览时，刷新此页即可。</p>
            </div>
            <section class="outputs">
              <h2>项目产物 <span>{{ run.artifacts.length }}</span></h2>
              <button v-for="item in run.artifacts" :key="item.revision" :class="{ selected: item.revision === selected?.revision }" @click="selected = item">
                <span class="icon"><Film v-if="item.mimeType.startsWith('video')" /><FileText v-else /></span>
                <div class="min-w-0 flex-1">
                  <strong class="block truncate">{{ item.path }}</strong>
                  <small>修订 {{ item.revision }} · {{ statuses[item.status] }}</small>
                </div>
                <CircleCheck v-if="item.status === 'approved'" class="ok" /><CircleDashed v-else />
              </button>
              <p v-if="!run.artifacts.length">
                工作台提交的各版文件会列在这里。
              </p>
              <div v-if="selected?.status === 'rejected' && selected.feedback" class="note">
                <b>修订 {{ selected.revision }} · 修改意见</b>
                <p>{{ selected.feedback }}</p>
              </div>
              <div class="note">
                <b><Folder />本机项目目录</b>
                <small>{{ project.root }}</small>
              </div>
            </section>
          </div>
        </template>
        <template v-else>
          <div class="flex items-center gap-3 flex-wrap">
            <h1>{{ screen === 'projects' ? '本地项目' : '工作流' }}</h1>
            <button v-if="screen === 'projects'" class="primary ml-auto" :disabled="busy" @click="navigate('workflows')">
              <Plus />新建项目
            </button>
            <button v-else class="primary ml-auto" :disabled="busy" @click="file?.click()">
              <Upload />导入工作流 ZIP
            </button>
            <input ref="file" hidden type="file" accept=".zip" @change="choose">
          </div>
          <p class="meta">
            {{ screen === 'projects' ? '项目文件和每次审阅的记录都保存在本机。' : '选择一个已安装的版本来创建项目。' }}
          </p>
          <div v-if="screen === 'projects' && library.projects.length" class="grid gap-3">
            <button v-for="p in library.projects" :key="p.root" class="row" :disabled="busy || !p.available || !p.digest" @click="work(() => open(p))">
              <Folder /><div><strong>{{ p.title }}</strong><small>{{ p.root }}</small></div><span v-if="!p.available || !p.digest">{{ p.available ? '尚未运行' : '目录不可用' }}</span><ArrowRight v-else class="ml-auto" />
            </button>
          </div>
          <div v-else-if="connected" class="grid gap-3">
            <button v-for="w in library.workflows" :key="w.ref" class="row" :disabled="busy || w.unreadable" @click="work(() => setup(w.ref))">
              <Layers /><div>
                <strong>{{ w.title || w.name }}</strong>
                <small><template v-if="w.title">{{ w.name }} · </template>v{{ w.version }}</small>
                <small>{{ w.unreadable ? '来源或清单异常' : w.registry ? `@${w.registry.author} · ${w.registry.origin}` : '本地导入' }} · {{ w.digest.slice(0, 12) }}</small>
              </div><span class="ml-auto shrink-0">{{ w.unreadable ? '清单无法读取' : '新建项目' }}</span><ArrowRight />
            </button>
            <div class="empty">
              <PackageOpen />
              <h2>{{ library.workflows.length ? '试用内置工作流' : '从一条工作流开始' }}</h2>
              <p>用视频制作示例体验写稿、分镜和审片。也可以从本机选择工作流 ZIP，先核对内容与权限。</p>
              <div class="flex gap-3 justify-center flex-wrap">
                <button class="primary" :disabled="busy" @click="preview()">
                  <Film />查看视频示例
                </button>
                <button v-if="screen === 'projects'" :disabled="busy" @click="file?.click()">
                  <Upload />导入工作流 ZIP
                </button>
              </div>
            </div>
          </div>
        </template>
      </div>
    </main>
    <DialogRoot :open="!!modal" @update:open="value => { if (!value && !busy) close() }">
      <DialogPortal>
        <DialogOverlay class="overlay" />
        <DialogContent class="modal">
          <DialogClose class="close" aria-label="关闭" :disabled="busy">
            <X />
          </DialogClose>
          <template v-if="modal === 'environment' && dependencies">
            <DialogTitle>准备本机依赖</DialogTitle>
            <DialogDescription>{{ dependencies.workflow.name }}@{{ dependencies.workflow.version }} · {{ dependencies.stage ? (stageNames[dependencies.stage] ?? dependencies.stage) : '工作流' }}需要以下依赖</DialogDescription>
            <strong>从 {{ dependencies.registry }} 下载 {{ dependencies.modules.length }} 个包</strong>
            <ul class="max-h-42 overflow-auto break-all">
              <li v-for="name in dependencies.modules" :key="name">
                {{ name }}
              </li>
            </ul>
            <p>{{ dependencies.previous ? '在新目录重建，保留原环境。' : '依赖保存在 Runwove 本机目录。' }}禁用安装脚本，不发送项目文件。</p>
            <details class="break-all">
              <summary class="cursor-pointer">
                {{ dependencies.manager }} · 查看程序和保存路径
              </summary>
              <p>{{ dependencies.binary }}</p>
              <p>{{ dependencies.destination }}</p>
            </details>
            <button class="primary" :disabled="busy" @click="prepare(dependencies.planId)">
              <PackageOpen />{{ busy ? '正在准备…' : '确认联网准备' }}
            </button>
          </template>
          <template v-else-if="modal === 'review'">
            <DialogTitle>退回修改</DialogTitle>
            <DialogDescription>{{ selected?.path }} · 修订 {{ selected?.revision }}</DialogDescription>
            <textarea v-model="feedback" rows="4" placeholder="写下需要调整的内容" />
            <button class="primary" :disabled="busy || !feedback.trim()" @click="change('reject')">
              <Undo2 />提交修改意见
            </button>
          </template>
          <template v-else-if="modal === 'install' && plan">
            <DialogTitle>确认导入工作流</DialogTitle>
            <DialogDescription>{{ source }} · {{ size(plan.bytes) }}</DialogDescription>
            <strong>{{ plan.workflow.name }} @ {{ plan.workflow.version }}</strong>
            <p>{{ plan.files.length }} 个文件 {{ plan.author ? ` · ${plan.author}` : '' }}</p>
            <ul>
              <li v-for="name in plan.files" :key="name">
                {{ name }}
              </li>
            </ul>
            <b>声明的权限</b>
            <p>{{ plan.permissions.requested.join('、') || '无' }}</p>
            <template v-if="plan.permissions.previous">
              <p>新增权限 · {{ plan.permissions.added.join('、') || '无' }}</p>
              <p>移除权限 · {{ plan.permissions.removed.join('、') || '无' }}</p>
            </template>
            <details>
              <summary>工具与环境检查</summary>
              <p v-for="entry in plan.diagnostics.findings" :key="entry.field">
                {{ entry.field }} · {{ entry.message }}
              </p>
              <pre>{{ JSON.stringify({ tools: plan.tools, environment: plan.environment, dependencies: plan.dependencies }, null, 2) }}</pre>
            </details>
            <details><summary>完整导入计划</summary><pre>{{ JSON.stringify(plan, null, 2) }}</pre></details>
            <p>仅安装到本机。不会执行脚本或授权调用服务。</p>
            <button class="primary" :disabled="busy" @click="install()">
              <Check />{{ plan.installed ? '使用已安装版本' : '确认导入' }}
            </button>
          </template>
          <template v-else-if="modal === 'setup' && manifest && workflow">
            <DialogTitle>新建本地项目</DialogTitle>
            <DialogDescription>
              {{ manifest.title }} · {{ workflow.name }}@{{ workflow.version }}
              <br>{{ workflow.registry ? `@${workflow.registry.author} · ${workflow.registry.origin}` : '本地导入' }} · {{ workflow.digest.slice(0, 12) }}
            </DialogDescription>
            <Setup :manifest="manifest" :busy="busy" @start="start" />
          </template>
          <p v-if="error" role="alert">
            {{ error }}
          </p>
        </DialogContent>
      </DialogPortal>
    </DialogRoot>
  </div>
</template>
