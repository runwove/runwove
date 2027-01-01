import type { Action, Options } from '@runwove/runtime-local'
import { openAsBlob } from 'node:fs'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { artifactSource, createProject, diagnose, findInstalled, listProjects, listWorkflows, localHome, openInstalled, startRun, status, updateRun } from '@runwove/runtime-local'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { imports } from './imports'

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

async function startProject(title: string, ref: string, options: Options) {
  if (typeof title !== 'string' || !/^[\p{L}\p{N} _，、-]{1,72}$/u.test(title) || !title.trim())
    throw new Error('项目名称仅支持文字、数字、空格、中文逗号、顿号、下划线和短横线')
  const pin = await findInstalled(ref)
  const workflow = await openInstalled(pin)
  await diagnose(workflow, options)
  const folder = join(localHome(), 'projects')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if (!(await lstat(folder)).isDirectory())
    throw new Error('项目根目录无效')
  const path = join(folder, title.trim())
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST')
      throw new Error('已有同名项目，请更换名称')
    throw error
  })
  await createProject(path)
  return startRun(path, pin, options)
}

export function createApp(root: string, token: string, host: () => string) {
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
  app.get('/api/library', async c => c.json({ projects: await listProjects(), workflows: await listWorkflows() }))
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
  app.post('/api/projects', async (c) => {
    const { title, ref, inputs, config } = await c.req.json<Options & { title: string, ref: string }>()
    return c.json(await startProject(title, ref, { inputs, config }))
  })
  app.get('/api/projects/:id', async c => c.json(await status(await projectRoot(c.req.param('id')), true)))
  app.post('/api/projects/:id', async (c) => {
    const { type, revision, requestId, feedback } = await c.req.json<{ type: unknown, revision: number, requestId: string, feedback?: unknown }>()
    const action = reviewAction(type, feedback)
    return c.json(await updateRun(await projectRoot(c.req.param('id')), { action, requestId, revision }))
  })
  app.get('/api/projects/:id/:run/:item/:revision', async (c) => {
    const { id, run, item, revision } = c.req.param()
    const { source, artifact } = await artifactSource(await projectRoot(id), item, Number(revision), run)
    c.header('Content-Type', 'application/octet-stream')
    c.header('Content-Length', String(artifact.size))
    return c.body((await openAsBlob(source)).stream())
  })
  return { app, dispose: library.dispose }
}
