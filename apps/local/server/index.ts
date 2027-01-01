import type { Action, Options, Request as RunRequest } from '@runwove/runtime-local'
import type { Development } from './development'
import { openAsBlob } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { artifactSource, createLocalRun, findInstalled, listProjects, listWorkflows, openInstalled, prepareEnvironment, status, updateRun } from '@runwove/runtime-local'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { registerDeveloper } from './development'
import { imports } from './imports'
import { registerProviders } from './providers'

async function projectRoot(id: string) {
  const rows = (await listProjects(id)).filter(row => row.projectId === id && row.available)
  if (rows.length !== 1)
    throw new Error('项目不存在或有多个副本，请检查本机项目索引')
  return rows[0]!.root
}

function reviewAction(type: unknown, feedback: unknown): Action {
  if (type === 'reject' && typeof feedback === 'string' && feedback.trim()) {
    return {
      type,
      feedback: feedback.trim(),
    }
  }
  if (type === 'approve' || type === 'pause' || type === 'resume')
    return { type }
  throw new Error('操作无效或退回意见为空')
}

export function createApp(root: string, token: string, host: () => string, development?: Development) {
  const app = new Hono()
  const library = imports(root)
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin')
    if (c.req.header('host') !== host() || (origin !== undefined && origin !== `http://${host()}`))
      return c.json({ error: '禁止跨站访问' }, 403)
    c.header('Content-Security-Policy', 'default-src \'self\'; img-src \'self\' blob: data:; media-src \'self\' blob:; style-src \'self\' \'unsafe-inline\'; frame-ancestors \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Cache-Control', 'no-store')
    await next()
  })
  app.use('/api/*', async (c, next) => {
    if (c.req.header('authorization') !== `Bearer ${token}`)
      return c.json({ error: '连接已失效，请重新打开终端中的完整链接' }, 401)
    await next()
  })
  app.use('/api/*', (c, next) => bodyLimit({
    maxSize: c.req.path === '/api/import/zip'
      ? 64 * 1024 * 1024
      : 256 * 1024,
    onError: ctx => ctx.json({ error: '请求体积超限' }, 413),
  })(c, next))
  app.onError((error, c) => c.json({ error: error.message }, 400))
  app.get('/', async c => c.html(await readFile(join(root, 'index.html'), 'utf8')))
  app.get('/assets/:file', async (c) => {
    const file = c.req.param('file')
    if (!/^[\w-]+\.(?:js|css)$/.test(file))
      return c.notFound()
    c.header('Content-Type', file.endsWith('.js')
      ? 'text/javascript'
      : 'text/css')
    return c.body(await readFile(join(root, 'assets', file)))
  })
  const stop = development
    ? registerDeveloper(app, development)
    : undefined
  registerProviders(app, projectRoot)
  app.get('/api/library', async c => c.json({
    projects: await listProjects(),
    workflows: await listWorkflows(),
    development: development ? true : undefined,
  }))
  app.post('/api/import/example', async c => c.json(await library.preview()))
  app.post('/api/import/zip', async c => c.json(await library.preview(await c.req.arrayBuffer())))
  app.post('/api/install/:id', async c => c.json(await library.install(c.req.param('id'))))
  app.delete('/api/install/:id', async (c) => {
    await library.cancel(c.req.param('id'))
    return c.json({ ok: true })
  })
  app.get('/api/workflows/:ref', async (c) => {
    const workflow = await openInstalled(await findInstalled(c.req.param('ref')))
    return c.json(workflow.manifest)
  })
  app.get('/api/environments/:ref', async c => c.json(await prepareEnvironment(c.req.param('ref'))))
  app.post('/api/environments/:ref/:plan', async c => c.json(await prepareEnvironment(c.req.param('ref'), c.req.param('plan'))))
  app.post('/api/projects', async (c) => {
    const { title, ref, inputs, config } = await c.req.json<Options & { title: string, ref: string }>()
    return c.json(await createLocalRun(title, await findInstalled(ref), { inputs, config }))
  })
  app.get('/api/projects/:id', async c => c.json(await status(await projectRoot(c.req.param('id')), true)))
  app.post('/api/projects/:id', async (c) => {
    const { type, revision, requestId, feedback, runId, review } = await c.req.json<{
      type: unknown
      revision: number
      requestId: string
      feedback?: unknown
      runId: string
      review?: RunRequest['review']
    }>()
    const action = reviewAction(type, feedback)
    const projectId = c.req.param('id')
    if (!runId || ((type === 'approve' || type === 'reject') && !review))
      throw new Error('缺少运行或审阅目标，请刷新页面')
    return c.json(await updateRun(await projectRoot(projectId), {
      projectId,
      runId,
      action,
      review,
      requestId,
      revision,
    }))
  })
  app.get('/api/projects/:id/:run/:item/:revision', async (c) => {
    const { id, run, item, revision } = c.req.param()
    const { source, artifact } = await artifactSource(await projectRoot(id), item, Number(revision), run)
    c.header('Content-Type', 'application/octet-stream')
    c.header('Content-Length', String(artifact.size))
    return c.body((await openAsBlob(source)).stream())
  })
  return {
    app,
    dispose: async () => {
      stop?.()
      await library.dispose()
    },
  }
}
