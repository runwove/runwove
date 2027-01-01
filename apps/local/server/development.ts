import type { Options } from '@runwove/runtime-local'
import type { Hono } from 'hono'
import type { FSWatcher } from 'node:fs'
import { watch } from 'node:fs'
import { dirname, join } from 'node:path'
import { createLocalRun, diagnose, inspectDraft, installDraft } from '@runwove/runtime-local'

export interface Development {
  root: string
  home: string
  options: Options
}

type Draft = Awaited<ReturnType<typeof inspectDraft>>
type Snapshot = { draft: Draft } | { error: string }

// Watch only parents of declared files. Keep the last set during a broken edit.
export function registerDeveloper(app: Hono, { root, home, options }: Development) {
  const watchers = new Map<string, FSWatcher>()
  const logs: { time: string, message: string }[] = []
  let version = 0
  let dirty = true
  let result: Snapshot | undefined
  let loading: Promise<void> | undefined
  let retryAt = Infinity
  let closed = false

  function log(message: string) {
    logs.unshift({
      time: new Date().toISOString(),
      message,
    })
    logs.length = Math.min(logs.length, 30)
    version++
  }

  function observe(files: string[]) {
    const folders = new Map<string, Set<string>>()
    for (const file of [
      ...files,
      'README.md',
      'LICENSE',
      'workflow.lock',
    ]) {
      let entry = join(root, file)
      while (entry !== root) {
        const parent = dirname(entry)
        if (entry === parent)
          throw new Error('工作流文件超出目录')
        const children = folders.get(parent) ?? new Set<string>()
        children.add(entry)
        folders.set(parent, children)
        entry = parent
      }
    }
    for (const watcher of watchers.values())
      watcher.close()
    watchers.clear()
    for (const [folder, names] of folders) {
      try {
        const watcher = watch(folder, { persistent: false }, (_, file) => {
          if (!file || names.has(join(folder, file)))
            dirty = true
        })
        watcher.on('error', () => {
          watcher.close()
          retryAt = Date.now() + 3000
        })
        watchers.set(folder, watcher)
      }
      catch {
        retryAt = Date.now() + 3000
      }
    }
  }

  async function inspect() {
    dirty = false
    retryAt = Infinity
    try {
      const draft = await inspectDraft(root, options)
      if (closed)
        return
      observe(draft.plan.files)
      result = { draft }
      log(`校验完成 · ${draft.stages.length} 个阶段 · ${draft.plan.workflow.digest.slice(0, 10)}`)
    }
    catch (err) {
      const error = (err as Error).message
      if (!result || !('error' in result) || result.error !== error)
        log(`校验失败 · ${error}`)
      result = { error }
      retryAt = Date.now() + 3000
    }
  }

  observe(['runwove.yaml', 'WORKFLOW.md'])
  app.get('/api/dev', async (c) => {
    if (!loading && (dirty || Date.now() >= retryAt || c.req.query('refresh') === '1'))
      loading = inspect().finally(() => { loading = undefined })
    await loading
    if (c.req.query('since') === String(version))
      return c.json({ version })
    return c.json({ ...result, root, home, logs, version })
  })

  function current(planId: string) {
    if (!result || !('draft' in result) || result.draft.plan.planId !== planId)
      throw new Error('源文件已更新，请重新核对计划')
    return result.draft
  }

  // Reuse the inspected manifest. Form edits do not need to copy or hash the package.
  app.post('/api/dev/check', async (c) => {
    const { planId, inputs, config, stage } = await c.req.json<Options & { planId: string }>()
    const { manifest, stages, views } = current(planId)
    const workflow = {
      root,
      manifest,
      views: new Map(Object.entries(views)),
      stages: new Map(stages.map(s => [s.id, s.instructions])),
    }
    return c.json(await diagnose(workflow, { inputs, config, stage }))
  })

  app.post('/api/dev/run', async (c) => {
    const { title, planId, inputs, config, stage } = await c.req.json<Options & { title: string, planId: string }>()
    current(planId)
    const pin = await installDraft(root, planId)
    const state = await createLocalRun(title, pin, { inputs, config, stage })
    log(`创建调试项目 · ${title} · ${state.stageId}`)
    return c.json(state)
  })

  return () => {
    closed = true
    for (const watcher of watchers.values())
      watcher.close()
  }
}
