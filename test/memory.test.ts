import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeMemory, createProject, installWorkflow, listMemory, resolveMemory, startRun, status } from '@runwove/runtime-local'
import { expect, it, vi } from 'vitest'

it('keeps notes separate from package instructions, config, project state and siblings', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'runwove-memory-'))
  vi.stubEnv('RUNWOVE_HOME', home)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  const pin = await installWorkflow('examples/video-production')
  const a = join(home, 'first')
  const b = join(home, 'second')
  for (const path of [a, b]) {
    await createProject(path)
    await startRun(path, pin)
  }
  await changeMemory(a, { scope: 'user' }, '语言', '中文')
  await changeMemory(a, { scope: 'user' }, '开场', '问候')
  await changeMemory(a, { scope: 'workflow' }, '开场', '展示效果')
  await changeMemory(a, { scope: 'group', group: '系列' }, '开场', '前后对比')
  await changeMemory(a, { scope: 'project' }, '开场', '第一句直接演示')
  expect(await resolveMemory(a, '系列')).toEqual([
    { scope: 'user', key: '语言', value: '中文' },
    { scope: 'project', key: '开场', value: '第一句直接演示' },
  ])
  expect(await listMemory(b, { scope: 'project' })).toEqual([])
  expect((await resolveMemory(b, '系列'))[1]?.value).toBe('前后对比')
  expect((await resolveMemory(b))[1]?.value).toBe('展示效果')
  await changeMemory(a, { scope: 'project' }, '开场', null)
  expect((await resolveMemory(a, '系列'))[1]?.scope).toBe('group')
  expect(JSON.stringify(await status(a))).not.toContain('前后对比')
  await expect(changeMemory(a, { scope: 'group', group: '../bad' }, 'key', 'value')).rejects.toThrow()
  await expect(changeMemory(a, { scope: 'project' }, 'key', '## Title')).rejects.toThrow()
  const file = join(a, '.runwove', 'memory.md')
  await writeFile(file, 'unstructured private notes')
  await expect(changeMemory(a, { scope: 'project' }, 'key', 'value')).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('unstructured private notes')
})
