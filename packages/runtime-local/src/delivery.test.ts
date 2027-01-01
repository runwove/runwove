import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
  const pin = await installFixture()
  await createProject(dir)
  const options = {
    id: 'project',
    from: ['script'],
  }
  await writeFile(join(dir, 'script.md'), 'approved')
  await writeFile(join(dir, '.env'), 'private')
  let result = await startRun(dir, pin, {
    inputs: { topic: 'Runwove' },
  })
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
      type: 'configure',
      options: {
        config: { voiceSpeed: 1.6 },
      },
    },
  })
  result = await status(dir)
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
