import { randomBytes, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { login, logout, savedSession } from '../src/login'
import { subscriptions, whoami } from '../src/registry'

const keyring = vi.hoisted(() => ({
  getPassword: vi.fn(),
  setPassword: vi.fn(),
  deleteCredential: vi.fn(),
}))
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    getPassword = keyring.getPassword
    setPassword = keyring.setPassword
    deleteCredential = keyring.deleteCredential
  },
}))
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(),
}))

const origin = 'https://registry.test'
const id = randomUUID()
const secret = randomBytes(32).toString('hex')
const token = randomBytes(32).toString('hex')
const code = '00FFAABB'
const handle = 'reader'
const expires = Date.now() + 60000
const send = vi.fn()
const ready = vi.fn()
let password: string | null
beforeEach(() => {
  vi.resetAllMocks()
  password = null
  vi.stubEnv('RUNWOVE_REGISTRY_SESSION', undefined)
  vi.stubEnv('RUNWOVE_REGISTRY_STORE', undefined)
  vi.stubGlobal('fetch', send)
  keyring.getPassword.mockImplementation(async () => password)
  keyring.setPassword.mockImplementation(async (value: string) => {
    password = value
  })
  keyring.deleteCredential.mockImplementation(async () => {
    password = null
  })
  send.mockResolvedValueOnce(Response.json({ id, code, secret }, { status: 201 }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps exchange and session credentials out of receipts and revokes the saved session', async () => {
  send.mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ handle, token, expires }))
    .mockResolvedValueOnce(Response.json({ handle, role: 'reader' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  const receipt = await login(origin, ready)
  expect(ready.mock.calls).toEqual([
    [`${origin}/cli#${id}`, code],
  ])
  expect(receipt).toEqual({
    status: 'connected',
    handle,
    expires,
    origin,
    connection: id.slice(0, 8),
  })
  expect(await whoami()).toEqual({ handle, origin, role: 'reader' })
  await expect(login(origin, ready)).rejects.toThrow('已有登录')
  expect(await logout()).toEqual({ status: 'signed_out' })
  await expect(savedSession()).rejects.toThrow('请先使用')
  expect(send.mock.calls.map(([url, init]) => {
    expect(init.redirect).toBe('error')
    return [
      url,
      new Headers(init.headers).get('Authorization'),
    ]
  })).toEqual([
    [`${origin}/cli/start`, null],
    [`${origin}/cli/exchange`, `Bearer ${secret}`],
    [`${origin}/cli/exchange`, `Bearer ${secret}`],
    [`${origin}/v1/me`, `Bearer ${token}`],
    [`${origin}/cli/logout`, `Bearer ${token}`],
  ])
})

it('keeps all exact subscription matches and rejects ignored or mismatched filters', async () => {
  const title = '短文 + 资料 & 100%_#'
  const pin = {
    id,
    title,
    author: 'studio',
    name: 'article',
    version: '1.0.0',
    state: 'published',
    created: Date.now(),
    digest: 'a'.repeat(64),
  }
  const other = {
    ...pin,
    id: randomUUID(),
    author: 'other',
  }
  send.mockResolvedValueOnce(Response.json({ handle, token, expires }))
  await login(origin, ready)
  const page = {
    match: title,
    items: [pin, other],
    nextOffset: null,
  }
  send.mockResolvedValueOnce(Response.json(page))
  const result = await subscriptions('20', title)
  expect(result).toMatchObject({ origin, ...page })
  expect(send).toHaveBeenLastCalledWith(`${origin}/v1/subscriptions?${new URLSearchParams({ offset: '20', match: title })}`, expect.objectContaining({ method: 'GET', redirect: 'error' }))
  for (const match of [pin.name, `${pin.name}@${pin.version}`]) {
    send.mockResolvedValueOnce(Response.json({ ...page, match }))
    expect((await subscriptions('0', match)).items).toHaveLength(2)
  }
  send.mockResolvedValueOnce(Response.json({ items: [], nextOffset: null }))
  await expect(subscriptions('0', title)).rejects.toThrow('未确认查找词')
  for (const invalid of [
    { title: '别的工作流' },
    { state: 'revoked' },
    { author: '' },
    { digest: 'bad' },
  ]) {
    send.mockResolvedValueOnce(Response.json({
      ...page,
      items: [
        pin,
        {
          ...other,
          ...invalid,
        },
      ],
    }))
    await expect(subscriptions('0', title)).rejects.toThrow('注册中心')
  }
})

it('validates subscription lookup before reading credentials', async () => {
  for (const match of [
    '',
    '  ',
    'x'.repeat(4097),
    'a\0b',
  ])
    await expect(subscriptions('0', match)).rejects.toThrow('工作流标题')
  expect(keyring.getPassword).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('rejects non-origins and external test sessions before connecting', async () => {
  for (const address of [
    'http://remote.test',
    'https://user@registry.test',
    `${origin}/cli`,
    `${origin}#fragment`,
  ])
    await expect(login(address, ready)).rejects.toThrow('HTTPS')
  vi.stubEnv('RUNWOVE_REGISTRY_SESSION', '/external.json')
  await expect(login(origin, ready)).rejects.toThrow('外部测试会话')
  await expect(logout()).rejects.toThrow('外部测试会话')
  expect(send).not.toHaveBeenCalled()
})

it('stops on browser failure or denial without storing credentials', async () => {
  const controller = new AbortController()
  await expect(login(origin, () => controller.abort(new Error('browser')), controller.signal)).rejects.toThrow('browser')
  expect(send).toHaveBeenCalledTimes(1)
  send.mockResolvedValueOnce(Response.json({ id, code, secret }))
    .mockResolvedValueOnce(new Response(null, { status: 410 }))
  await expect(login(origin, ready)).rejects.toThrow('拒绝或过期')
  expect(keyring.setPassword).not.toHaveBeenCalled()
})

it('revokes a newly issued token if the keyring cannot store it', async () => {
  send.mockResolvedValueOnce(Response.json({ handle, token, expires }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  keyring.setPassword.mockRejectedValueOnce(new Error(token))
  await expect(login(origin, ready)).rejects.toThrow('系统凭据存储不可用')
  expect(send).toHaveBeenLastCalledWith(`${origin}/cli/logout`, expect.objectContaining({
    headers: { Authorization: `Bearer ${token}` },
  }))
  expect(password).toBeNull()
})
