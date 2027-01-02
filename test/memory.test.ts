import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changeMemory, createProject, getMemory, listMemory, resolveMemory, startRun, status } from '@runwove/runtime-local'
import { expect, it, vi } from 'vitest'
import { installFixture } from './fixtures'

it('keeps notes separate from package instructions, config, project state and siblings', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'runwove-memory-'))
  vi.stubEnv('RUNWOVE_HOME', home)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })
  const pin = await installFixture()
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

it('checks one scoped preference under the write lock without blocking unrelated changes', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'runwove-preferences-'))
  vi.stubEnv('RUNWOVE_HOME', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    return rm(home, { recursive: true, force: true })
  })
  const a = join(home, 'first')
  const b = join(home, 'second')
  await createProject(a)
  await createProject(b)
  const project = { scope: 'project' } as const
  const empty = await getMemory(a, project, '开场')
  expect(empty.value).toBeNull()
  expect(empty.etag).toMatch(/^[a-f0-9]{64}$/)
  await expect(changeMemory(b, project, '开场', '错项目', empty.etag)).rejects.toThrow(/目标不匹配/)
  await expect(changeMemory(a, { scope: 'user' }, '开场', '错范围', empty.etag)).rejects.toThrow(/目标不匹配/)
  await expect(changeMemory(a, project, '标题', '错条目', empty.etag)).rejects.toThrow(/目标不匹配/)
  await changeMemory(a, project, '标题', '另一条偏好')
  const attempts = await Promise.allSettled([
    changeMemory(a, project, '开场', '前后对比', empty.etag),
    changeMemory(a, project, '开场', '直接演示', empty.etag),
  ])
  expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(attempts.find(result => result.status === 'rejected')?.reason.message).toMatch(/记忆已变化/)
  const saved = await getMemory(a, project, '开场')
  expect(['前后对比', '直接演示']).toContain(saved.value)
  expect(JSON.stringify(saved)).not.toContain('另一条偏好')
  await expect(changeMemory(a, project, '开场', null, empty.etag)).rejects.toThrow(/记忆已变化/)
  expect(await getMemory(a, project, '开场')).toEqual(saved)
  await changeMemory(a, project, '开场', null, saved.etag)
  expect(await listMemory(a, project)).toEqual([
    { scope: 'project', key: '标题', value: '另一条偏好' },
  ])
  await expect(changeMemory(a, project, '开场', '不应恢复', saved.etag)).rejects.toThrow(/记忆已变化/)
  const group = { scope: 'group', group: '短片' } as const
  const shared = await getMemory(a, group, '开场')
  await expect(changeMemory(a, { ...group, group: '其他' }, '开场', '错组', shared.etag)).rejects.toThrow(/不匹配/)
  await changeMemory(b, group, '开场', '同组共享', shared.etag)
  expect((await getMemory(a, group, '开场')).value).toBe('同组共享')
})
