import { appendFile, cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPackage, packWorkflow, prepareWorkflow } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'

let dir: string
let source: string
let zip: string

beforeEach(async ({ onTestFinished }) => {
  dir = await mkdtemp(join(tmpdir(), 'runwove-pack-'))
  source = join(dir, '项目 源码')
  zip = join(dir, '发布.zip')
  vi.stubEnv('RUNWOVE_HOME', join(dir, 'local'))
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  })
  await cp('examples/video-production', source, { recursive: true })
})

it('previews exactly the selected files without staging or reading unrelated user data', async () => {
  for (const name of ['.env', '成片.mp4', '文稿.md', '分镜.md'])
    await writeFile(join(source, name), 'API_KEY=private-value-never-include')
  await writeFile(join(source, 'README.md'), `MINIMAX_API_KEY=\${MINIMAX_API_KEY}\nconst apiKey = process.env.MINIMAX_API_KEY\nprocess.env.NPM_CONFIG_FROZEN_LOCKFILE`)
  const report = await checkPackage(source)
  expect(report.ready).toBe(true)
  expect(report.findings).toEqual([])
  expect(report.files).toEqual([
    'README.md',
    'WORKFLOW.md',
    'runwove.yaml',
    'skills/writing/SKILL.md',
  ])
  expect(await readdir(dir)).toEqual(['项目 源码'])
  await writeFile(join(source, 'LICENSE'), 'test')
  await expect(packWorkflow(source, zip, report.digest)).rejects.toThrow('重新运行')
  expect(await readdir(dir)).toEqual(['项目 源码'])
  const updated = await checkPackage(source)
  const packed = await packWorkflow(source, zip, updated.digest)
  expect(updated).toMatchObject({ digest: packed.digest, files: packed.files, bytes: packed.bytes })
  expect((await prepareWorkflow(zip)).workflow.digest).toEqual(packed.digest)
})

it('reports one location per affected file including matches across stream chunks without exposing values', async () => {
  const value = 'private-value-must-stay-local'
  const prefix = 'x'.repeat(65536 - 10)
  await appendFile(join(source, 'runwove.yaml'), '\nresources: { template: instructions.txt }\n')
  await writeFile(join(source, 'instructions.txt'), `${prefix}\r\n\r\nMINIMAX_API_KEY=${value}\nAPI_KEY=${value}`)
  await writeFile(join(source, 'README.md'), `中文\n-----BEGIN OPENSSH PRIVATE KEY-----\n${value}`)
  await writeFile(join(source, 'workflow.lock'), JSON.stringify({ clientSecret: value }))
  await writeFile(join(source, 'LICENSE'), `Bearer ${value}`)
  const result = await checkPackage(source)
  expect(result.ready).toBe(false)
  expect(result.findings.map(f => [f.code, f.path, f.line])).toEqual([
    ['credential', 'LICENSE', 1],
    ['credential', 'README.md', 2],
    ['credential', 'instructions.txt', 3],
    ['credential', 'workflow.lock', 1],
  ])
  expect(JSON.stringify(result)).not.toContain(value)
  const error = await packWorkflow(source, zip, result.digest).catch((e: Error) => e)
  expect(error).toBeInstanceOf(Error)
  expect(String(error)).toContain('instructions.txt:3')
  expect(String(error)).not.toContain(value)
  expect(await readdir(dir)).toEqual(['项目 源码'])
})

it('rejects blank and unreadable skills while accepting the exact runtime limit', async () => {
  const path = 'skills/writing/SKILL.md'
  for (const text of [
    ' \n\t',
    'x'.repeat(256 * 1024 + 1),
  ]) {
    await writeFile(join(source, path), text)
    expect((await checkPackage(source)).findings).toMatchObject([
      { code: 'skill', path },
    ])
    await expect(packWorkflow(source, zip)).rejects.toThrow('技能')
  }
  await writeFile(join(source, path), 'x'.repeat(256 * 1024))
  expect((await checkPackage(source)).ready).toBe(true)
})
