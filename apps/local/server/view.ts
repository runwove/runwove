import type { openView } from '@runwove/runtime-local'
import { openAsBlob } from 'node:fs'
import { localApp } from './local'

type Result = { status: 'submitted', revision: number } | { status: 'cancelled' | 'expired' }

// A short-lived view must never register the management or provider routes.
export function createViewApp(root: string, token: string, host: () => string, view: Awaited<ReturnType<typeof openView>>) {
  const app = localApp(root, token, host, '/view')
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
  app.get('/api/view', c => c.json(view.info))
  app.get('/api/view/media/:id', async (c) => {
    const { source, artifact } = await view.media(c.req.param('id'))
    c.header('Content-Type', 'application/octet-stream')
    c.header('Content-Length', String(artifact.size))
    return c.body((await openAsBlob(source)).stream())
  })
  app.post('/api/view/cancel', c => c.json(finish({ status: 'cancelled' })))
  app.post('/api/view/submit', async (c) => {
    const data = await c.req.json<unknown>()
    if (busy || terminal)
      return c.json({ error: '本次提交已失效' }, 409)
    busy = true
    try {
      const { revision } = await view.submit(data)
      return c.json(finish({ status: 'submitted', revision }))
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
