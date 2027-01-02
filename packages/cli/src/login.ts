import { createHash } from 'node:crypto'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { localHome } from '@runwove/runtime-local'

const secretPattern = /^[0-9a-f]{64}$/
const storageError = '系统凭据存储不可用，请检查密钥服务。不会将登录凭证写入文件。'

interface Session {
  origin: string
  token: string
  handle: string
  expires: number
  connection: string
}

export function validOrigin(origin: string) {
  try {
    const url = new URL(origin)
    return url.origin === origin && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
  }
  catch {
    return false
  }
}

async function vault() {
  if (process.env.RUNWOVE_REGISTRY_SESSION)
    throw new Error('已指定外部测试会话，请先移除 RUNWOVE_REGISTRY_SESSION 再管理本机登录')
  const store = process.env.RUNWOVE_REGISTRY_STORE ?? 'secret-service'
  if (store !== 'secret-service' && !(store === 'keyutils' && process.platform === 'linux'))
    throw new Error('不支持该凭据存储')
  try {
    const { AsyncEntry } = await import('@napi-rs/keyring')
    const scope = createHash('sha256').update(localHome()).digest('hex')
    return new AsyncEntry(`Runwove.Registry.${scope}`, 'active', {
      linux: { store },
    })
  }
  catch {
    throw new Error(storageError)
  }
}

async function load() {
  const entry = await vault()
  try {
    const raw = await entry.getPassword()
    if (!raw)
      return null
    const session: Session = JSON.parse(raw)
    if (!validOrigin(session.origin) || !secretPattern.test(session.token) || !Number.isSafeInteger(session.expires))
      throw new Error(storageError)
    return session
  }
  catch {
    throw new Error(storageError)
  }
}

export async function savedSession() {
  const saved = await load()
  if (!saved)
    throw new Error('请先使用 runwove login 登录可信注册中心')
  if (saved.expires <= Date.now())
    throw new Error('登录已过期，请重新执行 runwove login')
  return saved
}

async function device(origin: string, action: 'start' | 'exchange' | 'logout', token?: string) {
  const response = await fetch(`${origin}/cli/${action}`, {
    method: 'POST',
    headers: token
      ? { Authorization: `Bearer ${token}` }
      : {},
    signal: AbortSignal.timeout(15000),
    redirect: 'error',
  })
  if (response.status === 410)
    throw new Error('登录请求已被拒绝或过期')
  if (!response.ok)
    throw new Error(`注册中心登录失败（HTTP ${response.status}）`)
  return response
}

async function readResponse(response: Response) {
  const reader = response.body?.getReader()
  if (!reader)
    throw new Error('登录响应为空')
  const buffer = new Uint8Array(4096)
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done)
        break
      buffer.set(value, size)
      size += value.length
    }
    return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)))
  }
  catch {
    throw new Error('登录响应格式错误')
  }
  finally {
    await reader.cancel()
  }
}

export async function login(origin: string, ready: (url: string, code: string) => void, signal?: AbortSignal) {
  if (!validOrigin(origin))
    throw new Error('请指定可信的 HTTPS 注册中心来源，开发环境允许 http://localhost:8787')
  const existing = await load()
  if (existing && existing.expires > Date.now())
    throw new Error('此工作台已有登录，请用 whoami 核对，切换账号前先 logout')
  const { id, code, secret } = await readResponse(await device(origin, 'start'))
  if (!/^[a-f0-9-]{36}$/.test(id) || !/^[A-F0-9]{8}$/.test(code) || !secretPattern.test(secret))
    throw new Error('注册中心未提供有效的登录请求')
  ready(`${origin}/cli#${id}`, code)
  const end = Date.now() + 300000
  while (Date.now() < end) {
    await delay(3000)
    signal?.throwIfAborted()
    const response = await device(origin, 'exchange', secret)
    if (response.status === 202) {
      await response.body?.cancel()
      continue
    }
    const { handle, expires, token } = await readResponse(response)
    if (!secretPattern.test(token) || !Number.isSafeInteger(expires) || expires <= Date.now() || !/^[a-z][a-z0-9-]{2,31}$/.test(handle))
      throw new Error('登录回执无效')
    const receipt = {
      origin,
      handle,
      expires,
      connection: id.slice(0, 8),
    }
    try {
      const entry = await vault()
      const record = JSON.stringify({ ...receipt, token })
      await entry.setPassword(record)
      if (await entry.getPassword() !== record)
        throw new Error(storageError)
    }
    catch {
      await device(origin, 'logout', token).catch(() => {})
      throw new Error(storageError)
    }
    return { status: 'connected', ...receipt }
  }
  throw new Error('确认超时，请重新登录')
}

export async function logout() {
  const current = await load()
  if (current) {
    if (current.expires > Date.now())
      await device(current.origin, 'logout', current.token)
    const entry = await vault()
    await entry.deleteCredential().catch(() => {
      throw new Error(storageError)
    })
  }
  return { status: 'signed_out' }
}
