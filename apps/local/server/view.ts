import type { openView } from '@runwove/runtime-local'
import { openAsBlob } from 'node:fs'
import process from 'node:process'
import { localApp } from './local'
import { saveConnection } from './providers'

type Saved = { status: 'submitted', revision: number } | { status: 'connected', connectionId: string }
type Result = Saved | { status: 'cancelled' | 'expired' }

// A session can only serve the routes for its specific interaction.
function session(app: ReturnType<typeof localApp>, path: '/api/view' | '/api/connection', submit: (data: unknown) => Promise<Saved>) {
  const { promise, resolve } = Promise.withResolvers<Result>()
  let busy = false
  let terminal: Result | undefined
  const timer = setTimeout(finish, 600000, { status: 'expired' })
  function finish(result: Result) {
    terminal = result
    clearTimeout(timer)
    if (!busy)
      resolve(result)
    return result
  }

  app.use('/api/*', async (c, next) => {
    c.header('Connection', 'close')
    if (terminal || busy)
      return c.json({ error: '此次交互已结束或正在保存' }, 409)
    await next()
  })
  app.post(`${path}/cancel`, c => c.json(finish({ status: 'cancelled' })))
  app.post(`${path}/submit`, async (c) => {
    const data = await c.req.json<unknown>().catch(() => null)
    if (busy || terminal)
      return c.json({ error: '本次提交已失效' }, 409)
    busy = true
    try {
      return c.json(finish(await submit(data)))
    }
    finally {
      busy = false
      if (terminal)
        resolve(terminal)
    }
  })
  return {
    app,
    result: promise,
    dispose: () => finish({ status: 'cancelled' }),
  }
}

export function createViewApp(root: string, token: string, host: () => string, view: Awaited<ReturnType<typeof openView>>) {
  const app = localApp(root, token, host, '/view')
  const active = session(app, '/api/view', async (data) => {
    const { revision } = await view.submit(data)
    return { status: 'submitted', revision }
  })
  app.get('/api/view', c => c.json(view.info))
  app.get('/api/view/media/:id', async (c) => {
    const { source, artifact } = await view.media(c.req.param('id'))
    c.header('Content-Type', 'application/octet-stream')
    c.header('Content-Length', String(artifact.size))
    return c.body((await openAsBlob(source)).stream())
  })
  return active
}

export function createConnectionApp(root: string, token: string, host: () => string) {
  const app = localApp(root, token, host, '/connection')
  const active = session(app, '/api/connection', async (data) => {
    const { id } = await saveConnection(data)
    return { status: 'connected', connectionId: id }
  })
  app.get('/api/connection', c => c.json({ linux: process.platform === 'linux' }))
  return active
}
