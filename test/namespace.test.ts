import type { RegistrySource } from '@runwove/runtime-local'
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeMemory, createProject, findInstalled, initWorkflow, inspectInstalled, installWorkflow, listMemory, openInstalled, prepareWorkflow, searchWorkflows, startRun, status, uninstallWorkflow, updateRun } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../apps/local/server/index'
import { scope as grantScope } from '../packages/runtime-local/src/profile'
import { openProject, projectRun } from '../packages/runtime-local/src/project'

const alice = { origin: 'https://registry.test', author: 'alice' }
const bob = { ...alice, author: 'bob' }
const mirror = { ...alice, origin: 'https://mirror.test' }
const short = 'article@0.1.0'
let home: string
let source: string
let file: string
let manifest: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'runwove-namespace-'))
  vi.stubEnv('RUNWOVE_HOME', home)
  source = join(home, 'source')
  file = join(source, 'runwove.yaml')
  await initWorkflow(source, 'article')
  manifest = await readFile(file, 'utf8')
  return async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})

async function add(registry?: RegistrySource, version = '0.1.0') {
  await writeFile(file, `${manifest.replace('0.1.0', version)}author: ${registry?.author ?? 'alice'}\n`)
  const plan = await prepareWorkflow(source, registry)
  await installWorkflow(source, plan.planId, registry)
  return plan
}

it('keeps identical names, versions and even bytes separate across installation sources', async () => {
  const local = await add()
  const first = await add(alice)
  const second = await add(bob)
  expect(first.installed).toBe(false)
  expect(first.workflow.digest).toBe(local.workflow.digest)
  expect(first.workflow.digest).not.toBe(second.workflow.digest)
  await expect(findInstalled(short)).rejects.toThrow('安装来源')
  await expect(findInstalled(short, first.workflow.digest)).rejects.toThrow('安装来源')
  expect(await findInstalled(short, second.workflow.digest)).toEqual(second.workflow)
  await expect(findInstalled(first.ref, second.workflow.digest)).rejects.toThrow('内容已改变')
  const other = await add(mirror)
  const matches = await searchWorkflows('主题短文')
  expect(matches).toHaveLength(4)
  expect(new Set(matches.map(item => item.ref)).size).toBe(4)
  for (const plan of [local, first, second, other]) {
    expect((await inspectInstalled(plan.ref)).workflow).toEqual(plan.workflow)
    expect(await searchWorkflows(plan.ref)).toMatchObject([
      { ref: plan.ref, digest: plan.workflow.digest },
    ])
  }
  await add(bob, '3.0.0')
  const upgrade = await add(alice, '0.2.0')
  expect(upgrade.permissions.previous).toEqual(first.workflow)
  expect((await add(mirror, '0.2.0')).permissions.previous).toEqual(other.workflow)
  await appendFile(join(source, 'WORKFLOW.md'), 'changed')
  await expect(prepareWorkflow(source, alice)).rejects.toThrow('不同内容')
})

it('preserves project identity, isolates workflow memory and restores only the retained source offline', async () => {
  const first = await add(alice)
  const other = await add(mirror)
  const upgrade = await add(alice, '0.2.0')
  const local = await add()
  const project = async (name: string, ref: string) => {
    const root = join(home, name)
    await createProject(root)
    return { root, run: await startRun(root, await findInstalled(ref)) }
  }
  const a = await project('first', first.ref)
  const b = await project('second', other.ref)
  const c = await project('local', local.ref)
  const d = await project('upgrade', upgrade.ref)
  const ctx = await openProject(a.root)
  const original = await projectRun(ctx)
  const grant = grantScope(ctx, original, 'speech')
  for (const workflow of [local.workflow, other.workflow])
    expect(grantScope(ctx, { ...original, workflow }, 'speech')).not.toBe(grant)
  expect(a.run.workflowRef).toBe(first.ref)
  expect(a.run.workflow.registry).toEqual(alice)
  const scope = { scope: 'workflow' } as const
  await changeMemory(a.root, scope, 'style', 'private')
  expect(await listMemory(b.root, scope)).toEqual([])
  expect(await listMemory(c.root, scope)).toEqual([])
  expect(await listMemory(d.root, scope)).toMatchObject([
    { value: 'private' },
  ])
  const plan = await uninstallWorkflow(first.ref)
  expect(plan.projects.map(row => row.projectId)).toEqual([a.run.projectId])
  await expect(uninstallWorkflow(other.ref, plan.planId)).rejects.toThrow('重新预览')
  const removed = await uninstallWorkflow(first.ref, plan.planId)
  if (!removed.removed)
    throw new Error('uninstall failed')
  await expect(status(a.root)).rejects.toThrow('恢复原包')
  expect(await status(b.root)).toEqual(b.run)
  expect(await status(c.root)).toEqual(c.run)
  const restore = await prepareWorkflow(removed.restoreFrom)
  expect(restore.workflow).toEqual(first.workflow)
  await installWorkflow(removed.restoreFrom, restore.planId)
  expect(await status(a.root)).toEqual(a.run)
  await updateRun(a.root, {
    requestId: a.run.requestId,
    revision: a.run.revision,
    action: { type: 'cancel' },
  })
  await expect(startRun(a.root, other.workflow)).rejects.toThrow('绑定不一致')
})

it('binds plans to the selected registry and checks publisher metadata without trusting adjacent files', async () => {
  const first = await add(alice)
  await expect(installWorkflow(source, first.planId, mirror)).rejects.toThrow('计划不匹配')
  await expect(prepareWorkflow(source, bob)).rejects.toThrow('作者')
  await expect(prepareWorkflow(source, { ...alice, origin: 'https://name:pass@registry.test' })).rejects.toThrow('来源')
  await writeFile(join(home, 'source.json'), JSON.stringify({ ...first.workflow, origin: 'registry' }))
  expect((await prepareWorkflow(source)).workflow.registry).toBeUndefined()
  await writeFile(join(first.destination, 'source.json'), JSON.stringify({ ...first.workflow, origin: 'registry', registry: mirror }))
  await expect(openInstalled(first.workflow)).rejects.toThrow('来源')
  await expect(findInstalled(first.ref)).rejects.toThrow('来源')
  const second = await add(bob)
  expect(await searchWorkflows(short)).toEqual(expect.arrayContaining([
    expect.objectContaining({ ref: first.ref, unreadable: true }),
    expect.objectContaining({ ref: second.ref, registry: bob }),
  ]))
  await expect(findInstalled(short)).rejects.toThrow('来源')
  expect(await findInstalled(second.ref)).toEqual(second.workflow)
})

it('opens the selected same-name workflow in Local Web and rejects an ambiguous project request', async () => {
  const first = await add(alice)
  const second = await add(bob)
  const host = '127.0.0.1:4100'
  const { app, dispose } = createApp(home, 'test', () => host)
  const headers = { host, authorization: 'Bearer test' }
  try {
    const library = await (await app.request('/api/library', { headers })).json()
    expect(library).toMatchObject({
      workflows: expect.arrayContaining([
        expect.objectContaining({ ref: first.ref }),
        expect.objectContaining({ ref: second.ref }),
      ]),
    })
    const start = (ref: string, digest: string) => app.request('/api/projects', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: 'demo',
        ref,
        digest,
        inputs: { topic: 'local' },
      }),
    })
    expect((await start(short, '')).status).toBe(400)
    expect((await start(second.ref, first.workflow.digest)).status).toBe(400)
    const result = await start(second.ref, second.workflow.digest)
    expect(await result.json()).toMatchObject({ workflowRef: second.ref, workflow: second.workflow })
  }
  finally {
    await dispose()
  }
})
