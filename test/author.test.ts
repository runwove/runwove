import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalRun, createProject, developmentWorkspace, initWorkflow, inspectDraft, inspectPublication, installDraft, listWorkflows, packWorkflow, status } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'

let dir: string
let source: string

beforeEach(async ({ onTestFinished }) => {
  dir = await mkdtemp(join(tmpdir(), 'runwove-author-'))
  source = join(dir, 'My Article')
  vi.stubEnv('RUNWOVE_HOME', join(dir, 'home'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await rm(dir, { recursive: true, force: true })
  })
})

it('creates a runnable host template without overwriting concurrent files', async () => {
  await expect(initWorkflow(source, 'Invalid/ID')).rejects.toThrow(/名称/)
  const results = await Promise.allSettled([
    initWorkflow(source),
    initWorkflow(source),
  ])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect((await readdir(source)).sort()).toEqual(['WORKFLOW.md', 'runwove.yaml'])
  const draft = await inspectDraft(source)
  expect(draft.manifest.name).toBe('my-article')
  expect(draft.manifest).not.toHaveProperty('author')
  expect(draft.manifest).not.toHaveProperty('license')
  expect(draft.diagnostics.ready).toBe(false)
  expect(draft.plan.files).toEqual(['WORKFLOW.md', 'runwove.yaml'])
  await writeFile(join(source, 'WORKFLOW.md'), 'custom')
  await expect(initWorkflow(source)).rejects.toThrow(/已存在/)
  expect(await readFile(join(source, 'WORKFLOW.md'), 'utf8')).toBe('custom')
})

it('creates an offline template with only the publication fields the author supplied', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const fields = { author: 'studio-one', license: '试用许可: 仅供内测 #1' }
  await initWorkflow(source, 'reader-trial', fields)
  const { manifest, report } = await inspectPublication(source)
  expect(manifest).toMatchObject({ ...fields, name: 'reader-trial', version: '0.1.0' })
  expect(report).toMatchObject({
    ready: true,
    files: ['WORKFLOW.md', 'runwove.yaml'],
  })
  await expect(initWorkflow(source, 'renamed', { license: 'MIT' })).rejects.toThrow('已存在')
  expect((await inspectPublication(source)).report.digest).toBe(report.digest)
  for (const key of ['author', 'license'] as const) {
    const path = join(dir, key)
    await initWorkflow(path, undefined, { [key]: fields[key] })
    const partial = await inspectPublication(path)
    expect(partial.manifest[key]).toBe(fields[key])
    expect(partial.report.findings.map(issue => issue.field)).toEqual([
      key === 'author'
        ? 'license'
        : 'author',
    ])
  }
  expect(send).not.toHaveBeenCalled()
})

it('rejects malformed publication fields before creating the source directory', async () => {
  for (const metadata of [
    { author: '@alice' },
    { author: 'ab' },
    { author: 'ALICE' },
    { license: '  ' },
    { license: 'MIT\nauthor: other' },
    {
      license: 'x'.repeat(4097),
    },
  ]) {
    await expect(initWorkflow(source, undefined, metadata)).rejects.toThrow(/author|license/)
  }
  expect(await readdir(dir)).toEqual([])
})

it('refuses project directories and existing symbolic links', async () => {
  const project = await createProject(source)
  await expect(initWorkflow(project.root)).rejects.toThrow(/项目目录/)
  await expect(developmentWorkspace(project.root)).rejects.toThrow(/项目目录/)
  await symlink(join(dir, 'missing'), join(dir, 'runwove.yaml'))
  await expect(initWorkflow(dir)).rejects.toThrow(/已存在/)
  expect(await readdir(dir)).not.toContain('WORKFLOW.md')
})

it('checks the plan at launch and preserves old drafts after same-version edits', async () => {
  await initWorkflow(source)
  const original = await developmentWorkspace(source)
  const base = await inspectDraft(source)
  expect(await listWorkflows()).toEqual([])
  vi.stubEnv('RUNWOVE_HOME', original.home)
  const options = {
    inputs: { topic: '开发' },
  }
  const preview = await inspectDraft(source, options)
  expect(preview.diagnostics.ready).toBe(true)
  await expect(installDraft(source, base.plan.planId)).rejects.toThrow(/计划/)
  const pin = await installDraft(source, preview.plan.planId)
  const first = await createLocalRun('第一版', pin, options)
  const entry = join(source, 'WORKFLOW.md')
  await writeFile(entry, (await readFile(entry, 'utf8')).replace('三个核心观点', '两个核心观点'))
  await expect(installDraft(source, preview.plan.planId)).rejects.toThrow(/计划/)
  const next = await inspectDraft(source, options)
  const updated = await installDraft(source, next.plan.planId)
  const second = await createLocalRun('第二版', updated, options)
  expect(next.manifest.version).toBe(preview.manifest.version)
  expect(updated.version).not.toBe(pin.version)
  expect((await status(first.root)).task?.instructions).toContain('三个核心观点')
  expect(second.task?.instructions).toContain('两个核心观点')
  expect((await packWorkflow(source, join(dir, 'release.zip'))).digest).toBe(updated.digest)
  expect(await listWorkflows()).toHaveLength(2)
  vi.stubEnv('RUNWOVE_HOME', join(dir, 'home'))
  expect(await listWorkflows()).toEqual([])
})
