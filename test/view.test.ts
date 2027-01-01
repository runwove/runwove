import { Buffer } from 'node:buffer'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject, loadWorkflow, openView, packWorkflow, startRun, status, updateRun } from '@runwove/runtime-local'
import { parseView } from '@runwove/schema'
import { beforeEach, expect, it, vi } from 'vitest'
import { createConnectionApp, createViewApp } from '../apps/local/server/view'
import { installFixture } from './fixtures'

const source = 'examples/video-settings'
const host = '127.0.0.1:4001'
const headers = { host, authorization: 'Bearer test' }
let root: string
let project: string

beforeEach(async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'runwove-view-'))
  project = join(root, 'project')
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  onTestFinished(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
})

async function start() {
  const pin = await installFixture(source)
  await createProject(project)
  return startRun(project, pin, {
    config: { subject: 'demo' },
  })
}

it('packages only declared views and checks stages and bindings before distribution', async () => {
  const dir = join(root, 'author')
  await cp(source, dir, { recursive: true })
  await writeFile(join(dir, 'private.mp4'), 'private')
  await writeFile(join(dir, 'views', 'unused.yaml'), 'unused')
  const zip = join(root, 'example.zip')
  const packed = await packWorkflow(dir, zip)
  expect(packed.files).toEqual([
    'WORKFLOW.md',
    'runwove.yaml',
    'views/deliver.yaml',
    'views/review.yaml',
    'views/setup.yaml',
  ])
  expect((await installFixture(zip)).digest).toBe(packed.digest)
  const { manifest } = await loadWorkflow(dir)
  manifest.config!.key = { type: 'secret', title: 'key', scope: 'project' }
  manifest.config!.other = { type: 'string', title: 'other', scope: 'user' }
  for (const components of [
    [
      { type: 'html', html: '<script>' },
    ],
    [
      { type: 'text', field: 'subject', onChange: 'fetch()' },
    ],
    [
      { type: 'text', field: 'subject' },
      { type: 'text', field: 'subject' },
    ],
    [
      { type: 'text', field: 'key' },
    ],
    [
      { type: 'text', field: 'other' },
    ],
    [
      { type: 'slider', field: 'subject', step: 1 },
    ],
    [
      { type: 'slider', field: 'pace', step: 0 },
    ],
    [
      {
        type: 'file',
        field: 'poster',
        artifacts: ['other'],
      },
    ],
    [
      { type: 'preview', artifact: 'unknown' },
    ],
  ]) {
    expect(() => parseView(JSON.stringify({ title: 'page', stage: 'setup', components }), 'view.yaml', manifest)).toThrow()
  }
  await writeFile(join(dir, 'views/setup.yaml'), 'title: invalid\nstage: unknown\ncomponents: [{type: text, field: subject}]')
  await expect(installFixture(dir)).rejects.toThrow('未知阶段')
})

it('isolates view routes, verifies every value and accepts a single submission', async () => {
  const initial = await start()
  const view = await openView(project, 'setup')
  await expect(openView(project, 'deliver')).rejects.toThrow('当前运行阶段')
  const { app, result, dispose } = createViewApp(root, 'test', () => host, view)
  try {
    expect((await app.request('/api/view', {
      headers: { host },
    })).status).toBe(401)
    expect((await app.request('/api/view', {
      headers: { ...headers, origin: 'null' },
    })).status).toBe(403)
    for (const route of [
      '/',
      '/connection',
      '/api/connection',
      '/api/providers',
      '/api/library',
      '/api/projects',
    ])
      expect((await app.request(route, { headers })).status).toBe(404)
    expect((await app.request('/api/connection/submit', { method: 'POST', headers })).status).toBe(404)
    const info = await (await app.request('/api/view', { headers })).text()
    for (const privateValue of [
      initial.runId,
      initial.requestId,
      project,
      'poster',
    ])
      expect(info).not.toContain(privateValue)
    const post = (data: object) => app.request('/api/view/submit', {
      headers,
      method: 'POST',
      body: JSON.stringify(data),
    })
    for (const invalid of [
      { poster: 'private' },
      { pace: 1.23 },
      { subject: '' },
      { aspectRatio: 'other' },
      { subtitles: 1 },
    ])
      expect((await post(invalid)).status).toBe(400)
    expect((await post({ subject: 'new' })).status).toBe(200)
    expect(await result).toEqual({ status: 'submitted', revision: initial.revision + 1 })
    expect((await post({ subject: 'replay' })).status).toBe(409)
    expect((await status(project)).config.subject).toBe('new')
  }
  finally {
    dispose()
  }
})

it('blocks stale changes and leaves progress intact on cancellation or expiry', async () => {
  const initial = await start()
  const view = await openView(project, 'setup')
  const session = () => createViewApp(root, 'test', () => host, view)
  const cancelled = session()
  await cancelled.app.request('/api/view/cancel', { headers, method: 'POST' })
  expect(await cancelled.result).toEqual({ status: 'cancelled' })
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout'],
  })
  const expired = session()
  vi.advanceTimersByTime(600000)
  expect(await expired.result).toEqual({ status: 'expired' })
  vi.useRealTimers()
  expect((await expired.app.request('/api/view', { headers })).status).toBe(409)
  expect((await status(project)).revision).toBe(initial.revision)
  const paused = await updateRun(project, {
    ...initial,
    action: { type: 'pause' },
  })
  expect(paused.views).toEqual([])
  await expect(view.submit({ subject: 'overwrite' })).rejects.toThrow('请求已处理')
  expect((await status(project)).config.subject).toBe('demo')
})

it('previews pinned bytes, keeps approval in the host and restricts file choices', async () => {
  const initial = await start()
  const file = join(project, 'cover.png')
  await writeFile(file, Buffer.from('89504e470d0a1a0a', 'hex'))
  const pending = await updateRun(project, {
    ...initial,
    action: { type: 'submit', id: 'cover', path: 'cover.png' },
  })
  expect(pending.views.map(item => item.id)).toEqual(['review'])
  await expect(openView(project, 'setup')).rejects.toThrow('审阅')
  const review = await openView(project, 'review')
  expect((await review.media('cover')).artifact.size).toBe(8)
  await expect(review.media('other')).rejects.toThrow('未获准')
  await expect(review.submit({})).rejects.toThrow('无效')
  const approved = await updateRun(project, {
    ...pending,
    action: { type: 'approve' },
  })
  await expect(review.media('cover')).rejects.toThrow('已变化')
  await updateRun(project, {
    ...approved,
    action: { type: 'stage', stage: 'deliver' },
  })
  const deliver = await openView(project, 'deliver')
  await expect(deliver.submit({ poster: '../other.png' })).rejects.toThrow('无效')
  await writeFile(file, 'changed')
  await expect(deliver.submit({ poster: 'cover.png' })).rejects.toThrow('已变化')
})

it('isolates connection setup from project, workflow and account management APIs', async () => {
  const { app, result, dispose } = createConnectionApp(root, 'test', () => host)
  try {
    expect((await app.request('/api/connection', {
      headers: { host },
    })).status).toBe(401)
    const info = await app.request('/api/connection', { headers })
    expect(Object.keys(await info.json() as object)).toEqual(['linux'])
    for (const route of [
      '/',
      '/view',
      '/api/view',
      '/api/providers',
      '/api/projects',
      '/api/library',
    ])
      expect((await app.request(route, { headers })).status).toBe(404)
    for (const route of [
      '/api/view/submit',
      '/api/providers',
      '/api/providers/other/bind',
      '/api/providers/other/sample',
    ])
      expect((await app.request(route, { method: 'POST', headers })).status).toBe(404)
    const secret = 'test-placeholder'
    for (const body of [
      secret,
      JSON.stringify({ secret, storage: 'file' }),
      JSON.stringify({ secret, storage: 'system', allow: true }),
    ]) {
      const response = await app.request('/api/connection/submit', { method: 'POST', headers, body })
      expect(response.status).toBe(400)
      expect(await response.text()).not.toContain(secret)
    }
    await app.request('/api/connection/cancel', { method: 'POST', headers })
    expect(await result).toEqual({ status: 'cancelled' })
    expect((await app.request('/api/connection/submit', { method: 'POST', headers })).status).toBe(409)
  }
  finally {
    dispose()
  }
})
