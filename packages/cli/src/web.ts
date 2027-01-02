import type { ApprovalRequest } from '@runwove/runtime-local'
import type { Development } from '../../../apps/local/server/development'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { access } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { openProviderApproval, openView } from '@runwove/runtime-local'
import { createApp } from '../../../apps/local/server/index'
import { createApprovalApp, createConnectionApp, createViewApp } from '../../../apps/local/server/view'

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

export function openBrowser(url: string, onFailure: () => void) {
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

type Interaction =
  | { type: 'view', project: string, id: string }
  | { type: 'connection' }
  | { type: 'approval', project: string, request: ApprovalRequest }

async function openSession(root: URL, target: Interaction) {
  if (target.type === 'connection')
    return listen(root, 0, createConnectionApp)
  if (target.type === 'approval') {
    const approval = await openProviderApproval(target.project, target.request)
    return listen(root, 0, (dir, token, host) => createApprovalApp(dir, token, host, approval))
  }
  const view = await openView(target.project, target.id)
  return listen(root, 0, (dir, token, host) => createViewApp(dir, token, host, view))
}

export async function startInteraction(root: URL, target: Interaction, json: boolean, autoOpen: boolean) {
  const protectedPage = target.type === 'approval'
  if (protectedPage && !autoOpen)
    throw new Error('授权和试音只能由本机浏览器确认')
  const { url, instance, server } = await openSession(root, target)
  const link = url(target.type)
  console.log(json
    ? JSON.stringify({
        status: 'ready',
        url: autoOpen ? undefined : link,
      })
    : protectedPage
      ? '请在本机浏览器核对并确认操作'
      : `本机交互链接（请勿转发）\n${link}`)
  if (autoOpen) {
    openBrowser(link, () => {
      if (json || protectedPage) {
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
  if (json) {
    console.log(JSON.stringify(result))
  }
  else if (result.status === 'authorized') {
    console.log('项目授权完成，未发送试音请求')
  }
  else if (result.status === 'sampled') {
    console.log('试音已保存，请在原会话审阅')
  }
  else if (result.status === 'acknowledged') {
    console.log('已记录核对结果并解除等待，未重发试音请求')
  }
  else if (result.status === 'check_required') {
    console.log('请先核对项目状态与服务记录，不要重复操作')
  }
  else if (result.status === 'connected') {
    console.log('连接已保存到本机，项目授权需单独确认')
  }
  else {
    console.log(result.status === 'submitted'
      ? '配置已保存'
      : '交互结束，未提交')
  }
}
