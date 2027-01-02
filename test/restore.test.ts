import type { RegistrySource } from '@runwove/runtime-local'
import { createHash, randomUUID } from 'node:crypto'
import { appendFile, chmod, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject, initWorkflow, installWorkflow, listWorkflows, loadWorkflow, packWorkflow, prepareWorkflow, startRun, status, uninstallWorkflow } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { restore } from '../packages/cli/src/restore'

const origin = 'https://registry.test'
const registry = { origin, author: 'alice' }
const token = 'a'.repeat(64)
let root: string
let source: string
let project: string
let state: string
let session: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'runwove-restore-'))
  source = join(root, 'article')
  project = join(root, 'private project')
  state = join(project, '.runwove', 'state.json')
  session = join(root, 'session.json')
  vi.stubEnv('RUNWOVE_HOME', join(root, 'original'))
  vi.stubEnv('RUNWOVE_REGISTRY_SESSION', session)
  await initWorkflow(source, 'article')
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  return async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await rm(root, { recursive: true, force: true })
  }
})

async function setup(scope?: RegistrySource) {
  const plan = await prepareWorkflow(source, scope)
  const pin = await installWorkflow(source, plan.planId, scope)
  await createProject(project)
  const run = await startRun(project, pin, {
    inputs: { topic: 'private input' },
  })
  return { plan, pin, run }
}

it('uses only the original retained copy without requiring login, and never replaces a damaged installation', async () => {
  const { pin, plan, run } = await setup(registry)
  const mirror = { ...registry, origin: 'https://other.test' }
  const other = await prepareWorkflow(source, mirror)
  await installWorkflow(source, other.planId, mirror)
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  expect(await restore(project, { registry: true })).toMatchObject({ status: 'ready', ref: pin.ref })
  for (const ref of [other.ref, pin.ref])
    await uninstallWorkflow(ref, (await uninstallWorkflow(ref)).planId)
  const preview = await restore(project)
  if (preview.status !== 'preview')
    throw new Error('expected retained plan')
  expect(preview).toMatchObject({ network: false, operation: 'restore', workflow: plan.workflow })
  await expect(restore(project, { allow: plan.planId })).rejects.toThrow('重新预览')
  expect(await listWorkflows()).toEqual([])
  expect(await restore(project, { allow: preview.planId })).toMatchObject({
    status: 'restored',
    project: { status: 'ready', ref: pin.ref },
    installation: { registry },
  })
  expect(await status(project)).toEqual(run)
  const file = join(plan.destination, pin.digest, 'WORKFLOW.md')
  await chmod(file, 0o600)
  await appendFile(file, 'changed')
  await expect(restore(project, { registry: true })).rejects.toThrow('改变')
  await rm(join(plan.destination, pin.digest), { recursive: true })
  await expect(restore(project, { registry: true })).rejects.toThrow('不完整或摘要冲突')
  expect(send).not.toHaveBeenCalled()
})

it('keeps plain imports offline and binds approval to one project, checkpoint and exact source', async () => {
  const { pin } = await setup()
  const moved = join(root, 'other')
  await cp(project, moved, { recursive: true })
  vi.stubEnv('RUNWOVE_HOME', join(root, 'new'))
  expect(await restore(project)).toMatchObject({ status: 'missing', ref: pin.ref })
  await expect(restore(project, { registry: true })).rejects.toThrow('没有注册中心来源')
  const preview = await restore(project, { source })
  if (preview.status !== 'preview')
    throw new Error('expected source plan')
  expect(JSON.stringify(preview)).not.toContain('private input')
  const confirmed = { source, allow: preview.planId }
  await expect(restore(moved, confirmed)).rejects.toThrow('重新预览')
  const prior = await readFile(state, 'utf8')
  const record = JSON.parse(prior)
  await writeFile(state, JSON.stringify({
    ...record,
    requestId: randomUUID(),
    revision: record.revision + 1,
  }))
  await expect(restore(project, confirmed)).rejects.toThrow('重新预览')
  await writeFile(state, prior)
  const zip = join(root, 'clean.zip')
  await packWorkflow(source, zip)
  await appendFile(join(source, 'WORKFLOW.md'), 'changed')
  await expect(restore(project, confirmed)).rejects.toThrow('摘要')
  await expect(restore(project, { source: zip, allow: preview.planId })).rejects.toThrow('重新预览')
  expect(await listWorkflows()).toEqual([])
  const replacement = await restore(project, { source: zip })
  if (replacement.status !== 'preview')
    throw new Error('expected ZIP plan')
  expect(await restore(project, { source: zip, allow: replacement.planId })).toMatchObject({ status: 'restored' })
  expect(await readFile(state, 'utf8')).toBe(prior)
})

it('requests only the original subscription and binds recovery to account and live project', async () => {
  const { pin, run } = await setup(registry)
  vi.stubEnv('RUNWOVE_HOME', join(root, 'new'))
  const old = await readFile(state, 'utf8')
  const id = randomUUID()
  const zip = join(root, 'source.zip')
  await packWorkflow(source, zip)
  const bytes = await readFile(zip)
  const { manifest } = await loadWorkflow(source)
  const release = {
    id,
    name: pin.name,
    author: registry.author,
    version: pin.version,
    digest: pin.digest,
    state: 'published',
    subscribed: true,
    manifest,
    archiveHash: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
  }
  let changed = false
  const send = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
    expect(init.redirect).toBe('error')
    if (url === `${origin}/v1/subscriptions/alice/article/0.1.0`)
      return Response.json(release)
    expect(url).toBe(`${origin}/v1/releases/${id}/archive`)
    if (changed) {
      await writeFile(state, JSON.stringify({
        ...JSON.parse(old),
        requestId: randomUUID(),
      }))
    }
    return new Response(bytes)
  })
  vi.stubGlobal('fetch', send)
  const options = { registry: true }
  expect(await restore(project)).toMatchObject({ status: 'missing', ref: pin.ref })
  await expect(restore(project, { source })).rejects.toThrow('来源')
  await writeFile(session, JSON.stringify({ origin: 'https://mirror.test', token }), { mode: 0o600 })
  await expect(restore(project, options)).rejects.toThrow('登录服务')
  expect(send).not.toHaveBeenCalled()
  await writeFile(session, JSON.stringify({ origin, token }))
  release.subscribed = false
  await expect(restore(project, options)).rejects.toThrow('不一致')
  release.subscribed = true
  release.digest = '0'.repeat(64)
  await expect(restore(project, options)).rejects.toThrow('不一致')
  expect(send).toHaveBeenCalledTimes(2)
  release.digest = pin.digest
  const preview = await restore(project, options)
  if (preview.status !== 'preview')
    throw new Error('expected network plan')
  expect(preview).toMatchObject({
    network: true,
    ref: pin.ref,
    release: { id },
    source: `cloud:${id}`,
  })
  const confirmed = { ...options, allow: preview.planId }
  await writeFile(session, JSON.stringify({
    origin,
    token: 'b'.repeat(64),
  }))
  await expect(restore(project, confirmed)).rejects.toThrow('重新预览')
  await writeFile(session, JSON.stringify({ origin, token }))
  changed = true
  await expect(restore(project, confirmed)).rejects.toThrow('进度已变化')
  expect(await listWorkflows()).toEqual([])
  changed = false
  await writeFile(state, old)
  expect(await restore(project, confirmed)).toMatchObject({
    status: 'restored',
    project: { status: 'ready', ref: pin.ref },
    installation: { registry },
  })
  expect(await status(project, true)).toEqual(run)
  expect(await readFile(state, 'utf8')).toBe(old)
})
