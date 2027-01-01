import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject, indexProject, installWorkflow, listProjects, listWorkflows, startRun, status, uninstallWorkflow } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'

let root: string
let home: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'runwove-projects-'))
  home = join(root, 'home')
  vi.stubEnv('RUNWOVE_HOME', home)
  return async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('finds all namesakes and reindexes a moved project without restarting it', async () => {
  const a = await createProject(join(root, 'a', '第 1 期'))
  const b = await createProject(join(root, 'b', '第 1 期'))
  const pin = await installWorkflow('examples/video-production')
  const run = await startRun(a.root, pin, {
    inputs: { topic: 'private-topic' },
  })
  const matches = await listProjects('第 1 期')
  expect(matches.map(p => p.projectId)).toEqual([a.projectId, b.projectId])
  expect(matches.map(p => p.digest)).toEqual([pin.digest, null])
  expect(await listProjects(a.projectId)).toEqual([matches[0]])
  expect(await listProjects('%')).toEqual([])
  expect((await readFile(join(home, 'runs', 'projects.sqlite'))).includes('private-topic')).toBe(false)
  const dest = join(root, 'moved')
  await rename(a.root, dest)
  expect((await listProjects(a.projectId))[0]?.available).toBe(false)
  await rm(join(home, 'runs'), { recursive: true })
  expect(await listProjects()).toEqual([])
  await indexProject(dest)
  await indexProject(dest)
  expect(await listProjects()).toEqual([
    { ...matches[0], root: dest },
  ])
  expect(await status(dest)).toEqual(run)
})

it('preserves a committed run when the optional index is unavailable', async () => {
  const pin = await installWorkflow('examples/video-production')
  await writeFile(join(home, 'runs'), 'unavailable')
  const project = await createProject(join(root, 'demo'))
  expect(project.warning).toContain('project index')
  const run = await startRun(project.root, pin)
  expect(run.warning).toContain('project index')
  expect((await status(project.root)).runId).toBe(run.runId)
})

it('previews affected projects and restores the same run after an offline reinstall', async () => {
  const pin = await installWorkflow('examples/video-production')
  const id = `${pin.name}@${pin.version}`
  const first = await uninstallWorkflow(id)
  expect(first.projects).toEqual([])
  const project = await createProject(join(root, 'demo'))
  const run = await startRun(project.root, pin, {
    inputs: { topic: 'demo' },
  })
  await expect(uninstallWorkflow(id, first.planId)).rejects.toThrow(/重新预览/)
  expect(await status(project.root)).toEqual(run)
  const plan = await uninstallWorkflow(id)
  expect(plan.projects.map(p => p.projectId)).toEqual([project.projectId])
  const result = await uninstallWorkflow(id, plan.planId)
  expect(await listWorkflows()).toEqual([])
  expect(await listProjects()).toEqual(plan.projects)
  await expect(status(project.root)).rejects.toThrow(/恢复原包/)
  if (!result.removed)
    throw new Error('Missing recovery path')
  expect((await installWorkflow(result.restoreFrom)).digest).toEqual(pin.digest)
  await expect(uninstallWorkflow(id, plan.planId)).rejects.toThrow(/重新预览/)
  expect(await status(project.root)).toEqual(run)
})
