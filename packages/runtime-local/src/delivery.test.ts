import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openPromise } from 'yauzl'
import { installFixture } from '../../../test/fixtures'
import { createProject, previewBundle, startRun, status, updateRun } from './index'

it('archives only approved selections and binds the plan to the current revision', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'runwove-export-'))
  vi.stubEnv('RUNWOVE_HOME', join(dir, 'home'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })
  const fixture = join(dir, 'archiver')
  await mkdir(fixture)
  await writeFile(join(fixture, 'WORKFLOW.md'), '## script\nWrite.\n## render\nArchive.')
  await writeFile(join(fixture, 'runwove.yaml'), `schemaVersion: 1
kind: workflow
name: archiver
version: 1.0.0
title: Archive
runtime: { mode: host }
entry: ./WORKFLOW.md
requires:
  capabilities:
    archive.create: { version: ^1.0.0, stage: render }
permissions: { capabilities: [archive.create], filesystem: { read: [project], write: [project] } }
artifacts:
  script: { type: markdown, title: Text, stage: script }
  project: { type: archive, title: Archive, stage: render }
`)
  const pin = await installFixture(fixture)
  await createProject(dir)
  const options = {
    id: 'project',
    from: ['script'],
  }
  await writeFile(join(dir, 'script.md'), 'approved')
  await writeFile(join(dir, '.env'), 'private')
  let result = await startRun(dir, pin)
  await expect(previewBundle(dir, options)).rejects.toThrow(/当前阶段/)
  result = await updateRun(dir, {
    ...result,
    action: { type: 'submit', id: 'script', path: 'script.md' },
  })
  result = await updateRun(dir, {
    ...result,
    action: { type: 'approve' },
  })
  result = await updateRun(dir, {
    ...result,
    action: { type: 'stage', stage: 'render' },
  })
  await expect(previewBundle(dir, {
    ...options,
    from: ['storyboard'],
  })).rejects.toThrow(/不可打包/)
  await expect(previewBundle(dir, {
    ...options,
    from: ['script', 'script'],
  })).rejects.toThrow(/同名/)
  const first = await previewBundle(dir, options)
  expect(first.files).toHaveLength(1)
  await updateRun(dir, {
    ...result,
    action: {
      type: 'stage',
      stage: 'script',
    },
  })
  result = await updateRun(dir, {
    ...await status(dir),
    action: { type: 'stage', stage: 'render' },
  })
  const request = {
    ...result,
    action: { type: 'bundle' as const, ...options, allow: first.planId },
  }
  await expect(updateRun(dir, request)).rejects.toThrow(/计划不匹配/)
  const plan = await previewBundle(dir, options)
  request.action.allow = plan.planId
  await writeFile(join(dir, 'script.md'), 'changed')
  await expect(updateRun(dir, request)).rejects.toThrow(/已修改/)
  await writeFile(join(dir, 'script.md'), 'approved')
  const done = await updateRun(dir, request)
  expect(done.pending?.id).toBe('project')
  expect((await updateRun(dir, request)).receipt).toEqual(done.receipt)
  const archive = await openPromise(join(dir, plan.output))
  const contents = []
  for await (const entry of archive.eachEntry())
    contents.push(entry.fileName)
  expect(contents).toEqual(['script.md'])
})
