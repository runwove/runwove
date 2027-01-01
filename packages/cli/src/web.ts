import type { Development } from '../../../apps/local/server/development'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { openView } from '@runwove/runtime-local'
import { createApp } from '../../../apps/local/server/index'
import { createViewApp } from '../../../apps/local/server/view'

async function listen<T extends { app: ReturnType<typeof createApp>['app'], dispose: () => unknown }>(
  root: URL,
  port: number,
  factory: (root: string, token: string, host: () => string) => T,
) {
  await access(new URL('index.html', root)).catch(() => {
    throw new Error('未找到本地工作台资源，请先运行 pnpm build')
  })
  const token = randomBytes(32).toString('base64url')
  const hostname = '127.0.0.1'
  let host = ''
  const instance = factory(fileURLToPath(root), token, () => host)
  const { app, dispose } = instance
  const server = serve({ hostname, port, fetch: app.fetch })
  await once(server, 'listening').catch((error) => {
    dispose()
    throw error
  })
  const address = server.address()
  if (!address || typeof address === 'string')
    throw new Error('无法获取本机地址')
  host = `${hostname}:${address.port}`
  server.once('close', dispose)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => server.close())
  return {
    server,
    instance,
    url: (path: string) => `http://${host}/${path}#${token}`,
  }
}

export async function startWeb(root: URL, port: number, development?: Development) {
  const { url } = await listen(root, port, (dir, token, host) => createApp(dir, token, host, development))
  return url('')
}

function openBrowser(url: string, onFailure: () => void) {
  const win = process.platform === 'win32'
  const command = win
    ? 'rundll32.exe'
    : process.platform === 'darwin'
      ? '/usr/bin/open'
      : '/usr/bin/xdg-open'
  const child = spawn(command, win
    ? ['url.dll,FileProtocolHandler', url]
    : [url], { stdio: 'ignore' })
  child.once('error', onFailure)
  child.once('exit', (code) => {
    if (code !== 0)
      onFailure()
  })
  child.unref()
}

export async function startView(root: URL, project: string, id: string, json: boolean, autoOpen: boolean) {
  const view = await openView(project, id)
  const { url, instance, server } = await listen(root, 0, (dir, token, host) => createViewApp(dir, token, host, view))
  const link = url('view')
  console.log(json
    ? JSON.stringify({
        status: 'ready',
        url: autoOpen ? undefined : link,
      })
    : `本机交互链接（请勿转发）\n${link}`)
  if (autoOpen) {
    openBrowser(link, () => {
      if (json) {
        console.error('无法打开本机浏览器，请回到会话继续')
        instance.dispose()
      }
      else {
        console.error('无法自动打开浏览器，请使用本机链接')
      }
    })
  }
  const result = await instance.result
  server.close()
  // Some browsers leave speculative connections open without sending a request.
  if ('closeAllConnections' in server)
    setTimeout(() => server.closeAllConnections(), 1000).unref()
  console.log(json
    ? JSON.stringify(result)
    : result.status === 'submitted'
      ? '配置已保存'
      : '交互结束，未提交')
}
