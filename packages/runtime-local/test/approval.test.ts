import type { Action, ApprovalRequest } from '@runwove/runtime-local'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addMiniMax, createProject, listProviders, openProviderApproval, revokeProvider, startRun, status, updateRun } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { createApprovalApp } from '../../../apps/local/server/view'
import { installFixture } from '../../../test/fixtures'

vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    async setPassword() {}
    async getPassword() {
      return 'test-placeholder'
    }
  },
}))

const alias = 'speech.synthesize'
const selection = {
  kind: 'sample',
  alias,
  id: 'voicePreview',
  from: 'script',
  line: 2,
  start: 2,
  length: 3,
} as const
const host = '127.0.0.1:4321'
const headers = { host, authorization: 'Bearer test' }
const network = vi.fn()
let root: string
let connection: string
let current: Awaited<ReturnType<typeof status>>
const dispose: (() => void)[] = []

beforeEach(async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'runwove-approval-'))
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/nonexistent')
  vi.stubGlobal('fetch', network.mockReset().mockRejectedValue(new Error('offline')))
  onTestFinished(async () => {
    for (const close of dispose.splice(0))
      close()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  connection = (await addMiniMax('test-placeholder', 'system')).id
  await createProject(root)
  current = await startRun(root, await installFixture(), {
    inputs: { topic: 'private topic' },
    config: { voiceId: 'mock-voice' },
  })
  await writeFile(join(root, 'script.md'), '第一段私有内容\r\n🎬第二句，不外发其他内容。')
  for (const action of [
    { type: 'submit', id: 'script', path: 'script.md' },
    { type: 'approve' },
    { type: 'stage', stage: 'narration' },
  ] satisfies Action[]) {
    current = await updateRun(root, { ...current, action })
  }
})

function cursor() {
  return { requestId: current.requestId, revision: current.revision }
}

async function page(request: ApprovalRequest) {
  const approval = await openProviderApproval(root, request)
  const { app, result, dispose: close } = createApprovalApp(root, 'test', () => host, approval)
  dispose.push(close)
  const { planId } = approval.info.plan
  const post = (input: object) => app.request('/api/approval/submit', {
    headers,
    method: 'POST',
    body: JSON.stringify(input),
  })
  return { app, planId, result, post }
}

async function authorize() {
  const grant = await page({
    ...cursor(),
    alias,
    connection,
    kind: 'bind',
  })
  const result = await grant.post({ planId: grant.planId })
  expect(await result.json()).toEqual({ status: 'authorized', revision: current.revision + 1 })
  current = await status(root)
  expect(network).not.toHaveBeenCalled()
}

it('isolates approval routes, pins the grant and consumes a stale decision', async () => {
  const request = {
    ...cursor(),
    alias,
    connection,
    kind: 'bind',
  } as const
  const { app, planId, post } = await page(request)
  for (const path of [
    '/api/view',
    '/api/connection',
    '/api/providers',
    '/api/projects',
    '/',
  ])
    expect((await app.request(path, { headers })).status).toBe(404)
  expect((await app.request('/api/approval', {
    headers: { host },
  })).status).toBe(401)
  expect((await app.request('/api/approval', {
    headers: { ...headers, origin: 'null' },
  })).status).toBe(403)
  expect((await post({ planId, connection: 'other' })).status).toBe(400)
  expect((await post({ planId: 'wrong' })).status).toBe(400)
  await updateRun(root, {
    ...current,
    action: { type: 'pause' },
  })
  await expect(openProviderApproval(root, request)).rejects.toThrow('进度已变化')
  expect(await (await post({ planId })).json()).toEqual({ status: 'check_required' })
  expect((await post({ planId })).status).toBe(409)
  expect((await listProviders()).connections[0]?.grants).toBe(0)
})

it('limits the quote to an approved excerpt, validates ranges and allows cancellation', async () => {
  await expect(openProviderApproval(root, {
    ...cursor(),
    ...selection,
  })).rejects.toThrow('授权')
  await authorize()
  const request = {
    ...cursor(),
    ...selection,
  }
  for (const range of [
    { line: 0 },
    { line: 3 },
    { start: -1 },
    { length: 0 },
    { length: 500 },
  ]) {
    await expect(openProviderApproval(root, {
      ...request,
      ...range,
    })).rejects.toThrow()
  }
  const { app, result } = await page(request)
  const info = await (await app.request('/api/approval', { headers })).text()
  expect(JSON.parse(info).plan.input.text).toBe('第二句')
  for (const other of [
    '第一段私有内容',
    '不外发其他内容',
    'private topic',
    'test-placeholder',
  ])
    expect(info).not.toContain(other)
  await app.request('/api/approval/cancel', { headers, method: 'POST' })
  expect(await result).toEqual({ status: 'cancelled' })
  expect((await status(root)).revision).toBe(current.revision)
  expect(network).not.toHaveBeenCalled()
})

it.each(['edit', 'revoke'])('rechecks source and grant on confirmation after %s', async (change) => {
  await authorize()
  const { planId, post } = await page({
    ...cursor(),
    ...selection,
  })
  if (change === 'edit')
    await writeFile(join(root, 'script.md'), '已修改')
  else
    await revokeProvider(root, alias, connection)
  expect(await (await post({ planId, activated: true })).json()).toEqual({ status: 'check_required' })
  expect(network).not.toHaveBeenCalled()
})

it('only dispatches once on double click and stops on an ambiguous outcome', async () => {
  await authorize()
  const { post, planId, result } = await page({
    ...cursor(),
    ...selection,
  })
  const valid = { planId, activated: true }
  for (const invalid of [
    { planId },
    { planId, activated: false },
    { ...valid, text: 'changed' },
  ])
    expect((await post(invalid)).status).toBe(400)
  expect(network).not.toHaveBeenCalled()
  const replies = await Promise.all([
    post(valid),
    post(valid),
  ])
  expect(replies.map(r => r.status).sort()).toEqual([200, 409])
  expect(await result).toEqual({ status: 'check_required' })
  expect(network).toHaveBeenCalledTimes(1)
  expect(JSON.parse(network.mock.calls[0]![1].body).text).toBe('第二句')
  expect((await status(root)).unresolved?.status).toBe('unknown')
  await expect(openProviderApproval(root, {
    ...cursor(),
    ...selection,
  })).rejects.toThrow('核对')
})

it('only releases a reviewed receipt, without replaying audio or exposing transcripts', async () => {
  await authorize()
  const request = {
    ...cursor(),
    kind: 'reconcile' as const,
  }
  await expect(openProviderApproval(root, request)).rejects.toThrow('待核对')
  const sample = await page({
    ...cursor(),
    ...selection,
  })
  await sample.post({ planId: sample.planId, activated: true })
  const receipt = (await status(root)).unresolved!
  expect(receipt.startedAt).toBeDefined()
  const stale = await page(request)
  const { receiptId, ...original } = receipt
  const file = join(root, '.runwove', `speech-${current.requestId}.json`)
  // Simulate the provider completing after the browser read the initial dispatch.
  await writeFile(file, JSON.stringify({
    ...original,
    status: 'received',
    words: [
      { text: 'hidden transcript', start: 0, end: 1 },
    ],
  }))
  expect((await status(root)).unresolved?.receiptId).not.toEqual(receiptId)
  await stale.post({ planId: receipt.planId })
  expect(await stale.result).toEqual({ status: 'check_required' })
  expect((await status(root)).revision).toBe(current.revision)

  const check = await page(request)
  const body = await (await check.app.request('/api/approval', { headers })).text()
  expect(body).not.toContain('hidden transcript')
  expect(body).not.toContain('private topic')
  expect(JSON.parse(body).plan.status).toBe('received')
  expect((await check.post({ planId: receipt.planId, activated: true })).status).toBe(400)
  await check.app.request('/api/approval/cancel', { headers, method: 'POST' })
  expect(await check.result).toEqual({ status: 'cancelled' })
  expect((await status(root)).unresolved?.planId).toBe(receipt.planId)
  const retry = await page(request)
  await retry.post({ planId: receipt.planId })
  expect(await retry.result).toEqual({ status: 'acknowledged', revision: current.revision + 1 })
  expect((await retry.post({ planId: receipt.planId })).status).toBe(409)
  const after = await status(root)
  expect(after.unresolved).toBeUndefined()
  expect(after.pending).toBeUndefined()
  expect(after.runId).toBe(current.runId)
  expect(after.artifacts).toEqual(current.artifacts)
  expect(network).toHaveBeenCalledTimes(1)
})
