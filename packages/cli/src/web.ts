import type { Development } from '../../../apps/local/server/development'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createApp } from '../../../apps/local/server/index'

export async function startWeb(root: URL, port: number, development?: Development) {
  await access(new URL('index.html', root)).catch(() => {
    throw new Error('未找到本地工作台资源，请先运行 pnpm build')
  })
  const token = randomBytes(32).toString('base64url')
  const hostname = '127.0.0.1'
  let host = ''
  const { app, dispose } = createApp(fileURLToPath(root), token, () => host, development)
  const server = serve({ hostname, port, fetch: app.fetch })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('无法获取本机地址')
  host = `${hostname}:${address.port}`
  server.once('close', dispose)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => server.close())
  return `http://${host}/#${token}`
}
