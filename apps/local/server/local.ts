import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'

export function localApp(root: string, token: string, host: () => string, page: '/' | '/view' | '/connection' | '/approval') {
  const app = new Hono()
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
    maxSize: page === '/' && c.req.path === '/api/import/zip'
      ? 64 * 1024 * 1024
      : 256 * 1024,
    onError: ctx => ctx.json({ error: '请求体积超限' }, 413),
  })(c, next))
  app.onError((error, c) => c.json({ error: error.message }, 400))
  app.get(page, async c => c.html(await readFile(join(root, 'index.html'), 'utf8')))
  app.get('/assets/:file', async (c) => {
    const file = c.req.param('file')
    if (!/^[\w-]+\.(?:js|css)$/.test(file))
      return c.notFound()
    c.header('Content-Type', file.endsWith('.js')
      ? 'text/javascript'
      : 'text/css')
    return c.body(await readFile(join(root, 'assets', file)))
  })
  return app
}
