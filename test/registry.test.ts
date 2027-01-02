import { Buffer } from 'node:buffer'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initWorkflow, listWorkflows, loadWorkflow } from '@runwove/runtime-local'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { accessRelease, publish, subscriptions } from '../packages/cli/src/registry'

const origin = 'https://registry.test'
const id = randomUUID()
const token = randomBytes(32).toString('hex')
let root: string
let source: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'registry-test-'))
  file = join(root, 'session.json')
  source = join(root, 'article')
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  vi.stubEnv('RUNWOVE_REGISTRY_SESSION', file)
  await writeFile(file, JSON.stringify({ origin, token }), { mode: 0o600 })
  await initWorkflow(source)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('stops before upload on missing metadata, changed source or changed identity', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(publish(source)).rejects.toThrow('license')
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const plan = await publish(source)
  if (!('planId' in plan))
    throw new Error('missing plan')
  expect(JSON.stringify(plan)).not.toContain(token)
  await writeFile(file, JSON.stringify({
    origin,
    token: randomBytes(32).toString('hex'),
  }))
  await expect(publish(source, plan.planId)).rejects.toThrow('重新预览')
  await writeFile(file, JSON.stringify({ origin, token }))
  await appendFile(join(source, 'WORKFLOW.md'), '\n修改后的阶段说明')
  await expect(publish(source, plan.planId)).rejects.toThrow('重新预览')
  expect(send).not.toHaveBeenCalled()
})

it('keeps credentials bound to the configured service', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(accessRelease('subscribe', `https://other.test/v1/releases/${id}`)).rejects.toThrow('版本链接')
  await expect(accessRelease('subscribe', `https://other.test/workflows/${id}`)).rejects.toThrow('版本链接')
  await expect(accessRelease('subscribe', `cloud:${id}/archive`)).rejects.toThrow('版本链接')
  await writeFile(file, JSON.stringify({ origin: 'http://remote.test', token }))
  await expect(subscriptions()).rejects.toThrow('会话无效')
  await writeFile(file, `bad session ${token}`)
  await expect(subscriptions()).rejects.toThrow('会话无效')
  expect(send).not.toHaveBeenCalled()
})

it('checks archive bytes and content, then asks for separate install approval', async () => {
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const { manifest } = await loadWorkflow(source)
  const plan = await publish(source)
  if (!('planId' in plan))
    throw new Error('missing plan')
  const release = {
    id,
    manifest,
    files: plan.files,
    name: manifest.name,
    author: manifest.author,
    version: manifest.version,
    state: 'pending',
    digest: plan.digest,
    size: 0,
    archiveHash: '',
  }
  let bytes = Buffer.alloc(0)
  let subscribed = false
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error')
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${token}`)
    if (url === `${origin}/v1/submissions`) {
      expect(new Headers(init.headers).get('X-Runwove-Digest')).toBe(plan.digest)
      bytes = Buffer.from(init.body as Uint8Array)
      release.archiveHash = createHash('sha256').update(bytes).digest('hex')
      release.size = bytes.length
      return Response.json(release, { status: 201 })
    }
    if (url === `${origin}/v1/releases/${id}`)
      return Response.json(release)
    if (url === `${origin}/v1/subscriptions/${id}` && init.method === 'PUT') {
      expect(new Headers(init.headers).get('X-Runwove-Digest')).toBe(release.digest)
      subscribed = true
      return new Response(null, { status: 204 })
    }
    if (url === `${origin}/v1/releases/${id}/archive` && subscribed)
      return new Response(bytes)
    return new Response(null, { status: 403 })
  })
  const receipt = await publish(source, plan.planId)
  if (!('link' in receipt))
    throw new Error('missing link')
  await expect(accessRelease('subscribe', receipt.link)).rejects.toThrow('尚未发布')
  release.state = 'published'
  const sub = await accessRelease('subscribe', receipt.link)
  expect(await accessRelease('subscribe', `${origin}/workflows/${id}`)).toEqual(sub)
  if (!('planId' in sub))
    throw new Error('missing subscription preview')
  expect(subscribed).toBe(false)
  const ref = `cloud:${id}`
  await expect(accessRelease('install', ref)).rejects.toThrow('403')
  await accessRelease('subscribe', ref, sub.planId)
  const original = release.archiveHash
  release.archiveHash = '0'.repeat(64)
  await expect(accessRelease('install', ref)).rejects.toThrow('下载包')
  release.archiveHash = original
  release.digest = '0'.repeat(64)
  await expect(accessRelease('install', ref)).rejects.toThrow('摘要')
  release.digest = plan.digest
  const install = await accessRelease('install', ref)
  if (!('planId' in install))
    throw new Error('missing installation preview')
  await expect(accessRelease('install', ref, sub.planId)).rejects.toThrow('重新预览')
  expect(await listWorkflows()).toEqual([])
  const result = await accessRelease('install', ref, install.planId)
  expect(result).toMatchObject({ digest: plan.digest, version: manifest.version })
})
