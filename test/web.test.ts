import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject, packWorkflow, startRun, status, updateRun } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../apps/local/server/index'
import { installFixture } from './fixtures'

const host = '127.0.0.1:4001'
const headers = { host, authorization: 'Bearer test' }
let root: string
let app: ReturnType<typeof createApp>['app']

beforeEach(async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'runwove-web-'))
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  const server = createApp(root, 'test', () => host)
  app = server.app
  onTestFinished(async () => {
    await server.dispose()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
})

function post(path: string, data: object) {
  return app.request(path, {
    headers,
    method: 'POST',
    body: JSON.stringify(data),
  })
}

it('limits access to the local session and to explicitly served files', async () => {
  const url = '/api/library'
  expect((await app.request(url, {
    headers: { host },
  })).status).toBe(401)
  for (const extra of [
    { host: 'other:4001' },
    { origin: 'null' },
    { origin: 'https://other.invalid' },
  ]) {
    expect((await app.request(url, {
      headers: {
        ...headers,
        ...extra,
      },
    })).status).toBe(403)
  }
  expect((await app.request(url, { headers })).status).toBe(200)
  expect((await app.request('/example.zip', { headers })).status).toBe(404)
  expect((await post('/api/projects', { title: '../outside' })).status).toBe(400)
  expect((await post('/api/projects', {
    title: 'x'.repeat(262144),
  })).status).toBe(413)
})

it('requires the previewed plan and never installs a cancelled import', async () => {
  await packWorkflow('examples/video-production', join(root, 'example.zip'))
  const plan = await (await post('/api/import/example', {})).json() as { planId: string }
  const path = `/api/install/${plan.planId}`
  expect((await post(`${path}0`, {})).status).toBe(400)
  await app.request(path, { headers, method: 'DELETE' })
  expect((await post(path, {})).status).toBe(400)
  expect(await (await app.request('/api/library', { headers })).json()).toEqual({ projects: [], workflows: [] })
})

it('restricts reviews to the displayed revision and verifies artifact bytes', async () => {
  const pin = await installFixture()
  await createProject(root)
  const started = await startRun(root, pin, {
    inputs: { topic: 'demo' },
  })
  await writeFile(join(root, 'script.md'), 'first')
  const pending = await updateRun(root, {
    ...started,
    action: { type: 'submit', id: 'script', path: 'script.md' },
  })
  const project = `/api/projects/${started.projectId}`
  const media = `${project}/${started.runId}/script/${pending.pending!.revision}`
  expect(await (await app.request(media, { headers })).text()).toBe('first')
  const request = {
    runId: pending.runId,
    requestId: pending.requestId,
    revision: pending.revision,
    review: { id: 'script', revision: pending.pending!.revision },
  }
  expect((await post(project, {
    ...request,
    type: 'approve',
    review: { id: 'script', revision: 1 },
  })).status).toBe(400)
  expect((await status(root)).pending?.id).toBe('script')
  expect((await post(project, { ...request, type: 'cancel' })).status).toBe(400)
  await updateRun(root, {
    ...pending,
    action: { type: 'reject', feedback: 'revise' },
  })
  expect((await post(project, { ...request, type: 'approve' })).status).toBe(400)
  expect((await status(root)).artifacts[0]!.status).toBe('rejected')
  const object = join(root, '.runwove', 'objects', pending.pending!.digest)
  await rm(object)
  await writeFile(object, 'wrong')
  expect((await app.request(media, { headers })).status).toBe(400)
})
