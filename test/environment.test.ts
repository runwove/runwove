import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { diagnose, openInstalled, packWorkflow, prepareEnvironment } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { installFixture } from './fixtures'

let root: string
let source: string
const ref = 'test-dependencies@1.0.0'

beforeEach(async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'runwove-environment-'))
  source = join(root, 'fixture')
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  vi.stubEnv('PATH', root)
  vi.stubEnv('NPM_TOKEN', 'test-only')
  await cp('test/fixtures/registry', source, { recursive: true })
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
})

// An offline test double checks the exact subprocess boundary. smoke:environment
// exercises the real package manager, registry and generated links separately.
async function manager(version = '12.31.0') {
  await writeFile(join(root, 'pnpm'), `#!${process.execPath}
const fs = require('node:fs')
const assert = require('node:assert/strict')
assert.equal(process.env.NPM_TOKEN, undefined)
assert.equal(process.env.RUNWOVE_HOME, undefined)
if (process.argv[2] === '--version') {
  console.log('${version}')
  process.exit()
}
assert.deepEqual(fs.readdirSync('.').sort(), ['package.json', 'pnpm-lock.yaml'])
assert.equal(JSON.parse(fs.readFileSync('package.json')).scripts, undefined)
for (const flag of ['--ignore-scripts', '--ignore-pnpmfile', '--ignore-workspace', '--frozen-lockfile', 'https://registry.npmjs.org/'])
  assert.ok(process.argv.includes(flag))
fs.mkdirSync('node_modules')
fs.writeFileSync('node_modules/example.js', 'original')
`, { mode: 0o700 })
}

it('keeps generated video and dependency caches out of the workflow archive', async () => {
  const before = await packWorkflow(source, join(root, 'before.zip'))
  for (const path of ['文稿.md', '分镜.md', '成片.mp4'])
    await writeFile(join(source, path), 'local')
  await writeFile(join(source, '.npmrc'), 'private')
  const result = await packWorkflow(source, join(root, 'source.zip'))
  expect(result.digest).toBe(before.digest)
  expect(await readFile(result.path)).toEqual(await readFile(before.path))
  expect(result.files).toEqual([
    'WORKFLOW.md',
    'package.json',
    'pnpm-lock.yaml',
    'runwove.yaml',
  ])
})

it.each([
  ['integrity:', 'tarball: https://example.invalid/private, integrity:'],
  ['sha512-', 'sha1-'],
  ['is-number: 6.0.0', 'is-number: file:../secret'],
  ['is-number: 6.0.0', 'is-number: 5.0.0'],
  ['is-number: 6.0.0', 'is-number: git+https://example.invalid/repo'],
  ['packages:', 'patchedDependencies: {}\npackages:'],
  ['snapshots:', 'snapshots:\n  other@1.0.0: {}'],
])('rejects unsupported lock data %s → %s before launching pnpm', async (from, to) => {
  const path = join(source, 'pnpm-lock.yaml')
  await writeFile(path, (await readFile(path, 'utf8')).replace(from, to))
  await installFixture(source)
  await expect(prepareEnvironment(ref)).rejects.toThrow(/依赖|支持|完整性/)
  expect(await readdir(join(root, 'home'))).not.toContain('environments')
})

it.skipIf(process.platform === 'win32')('binds approval, checks phase readiness and reuses only intact environments', async () => {
  await manager()
  const pin = await installFixture(source)
  const workflow = await openInstalled(pin)
  const render = () => diagnose(workflow, { stage: 'render' })
  expect((await diagnose(workflow)).ready).toBe(true)
  expect((await render()).ready).toBe(false)
  const plan = await prepareEnvironment(ref)
  if (plan.ready)
    throw new Error('unexpected reuse')
  expect(plan.modules).toEqual(['is-number@6.0.0', 'is-odd@3.0.1'])
  await expect(prepareEnvironment(ref, 'wrong')).rejects.toThrow(/不匹配/)
  expect(await readdir(join(root, 'home'))).not.toContain('environments')
  const first = await prepareEnvironment(ref, plan.planId)
  if (!first.ready)
    throw new Error('expected installation')
  expect(first.reused).toBe(false)
  expect((await render()).ready).toBe(true)
  vi.stubEnv('PATH', '')
  expect(await prepareEnvironment(ref)).toMatchObject({ ready: true, reused: true, environment: first.environment })
  const file = join(first.environment.root, 'node_modules/example.js')
  await writeFile(file, 'modified')
  expect((await render()).ready).toBe(false)
  vi.stubEnv('PATH', root)
  await expect(prepareEnvironment(ref, plan.planId)).rejects.toThrow(/不匹配/)
  await manager('11.0.0')
  const attempt = await prepareEnvironment(ref)
  if (attempt.ready)
    throw new Error('expected a repair plan')
  await expect(prepareEnvironment(ref, attempt.planId)).rejects.toThrow(/需要 pnpm 12/)
  expect(await readFile(file, 'utf8')).toBe('modified')
  expect(await readdir(plan.destination)).not.toContainEqual(expect.stringMatching(/^\.prepare-/))
  await manager()
  await expect(prepareEnvironment(ref, attempt.planId)).rejects.toThrow(/不匹配/)
  const repair = await prepareEnvironment(ref)
  if (repair.ready)
    throw new Error('expected a new plan')
  const second = await prepareEnvironment(ref, repair.planId)
  if (!second.ready)
    throw new Error('expected repair')
  expect(second.environment.root).not.toBe(first.environment.root)
  await symlink(source, join(second.environment.root, 'outside'))
  expect((await render()).ready).toBe(false)
})

it.skipIf(process.platform === 'win32')('rejects a redirected environment directory', async () => {
  await manager()
  await installFixture(source)
  await symlink(source, join(root, 'home/environments'))
  await expect(prepareEnvironment(ref)).rejects.toThrow(/链接/)
})
