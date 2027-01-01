import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { setupSkill, skillPaths } from '../packages/cli/src/setup'

let root: string
let target: string
const network = vi.fn()

beforeEach(async ({ onTestFinished }) => {
  root = await mkdtemp(join(tmpdir(), 'runwove-setup-'))
  target = join(root, '.agents', 'skills', 'runwove')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubGlobal('fetch', network.mockReset())
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await rm(root, { force: true, recursive: true })
  })
  for (const file of ['bin/runwove.mjs', 'dist/index.mjs']) {
    await mkdir(join(root, file.split('/')[0]!))
    await writeFile(join(root, file), '')
  }
})

it('leaves a user-managed skill intact without fetching', async () => {
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'SKILL.md'), 'existing')
  await expect(setupSkill(root)).rejects.toThrow('备份')
  expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('existing')
  expect(network).not.toHaveBeenCalled()
})

it('rejects linked install roots', async () => {
  const other = join(root, 'elsewhere')
  await mkdir(other)
  await symlink(other, join(root, '.agents'), 'junction')
  await expect(setupSkill(root)).rejects.toThrow('链接')
  expect(await readdir(other)).toEqual([])
  expect(network).not.toHaveBeenCalled()
})

it('installs exactly the bundled skill offline and repeats without fetching', async () => {
  const source = join(root, 'skill')
  await cp('packages/cli/skill', source, { recursive: true })
  await writeFile(join(source, 'extra.mjs'), 'untrusted')
  const installed = await setupSkill(root)
  expect(installed).toMatchObject({
    status: 'installed',
    directory: target,
    cli: join(root, 'bin/runwove.mjs'),
  })
  expect(installed.revision).toMatch(/^[0-9a-f]{40}$/)
  expect((await readdir(target)).sort()).toEqual(['SKILL.md', 'references', 'scripts'])
  expect(await readdir(join(target, 'scripts'))).toEqual(['runwove.mjs'])
  for (const name of skillPaths)
    expect(await readFile(join(target, name), 'utf8')).toBe((await readFile(join(source, name), 'utf8')).replaceAll('\r\n', '\n'))
  expect(await setupSkill(root)).toEqual({ ...installed, status: 'ready' })
  expect(network).not.toHaveBeenCalled()
})

it.each(skillPaths)('rejects a modified bundled %s without a partial skill or network fallback', async (name) => {
  const source = join(root, 'skill')
  await cp('packages/cli/skill', source, { recursive: true })
  await writeFile(join(source, name), 'unverified')
  await expect(setupSkill(root)).rejects.toThrow('校验失败')
  expect(network).not.toHaveBeenCalled()
  expect(await readdir(join(root, '.agents', 'skills'))).toEqual([])
  expect(await readdir(join(root, '.agents'))).toEqual(['skills'])
})

it('requires a valid local directory and accepts a matching explicit source', async () => {
  await expect(setupSkill(root)).rejects.toThrow('本地技能目录')
  await symlink(join(root, 'other'), join(root, 'skill'), 'junction')
  await expect(setupSkill(root)).rejects.toThrow('符号链接')
  expect((await setupSkill(root, 'packages/cli/skill')).status).toBe('installed')
  expect(network).not.toHaveBeenCalled()
})

it('does not load unverified instructions or scripts from a local source', async () => {
  const source = join(root, 'skill')
  await mkdir(join(source, 'references'), { recursive: true })
  for (const name of [
    'SKILL.md',
    'references/local-cli.md',
    'references/local-mcp.md',
    'extra.mjs',
  ])
    await writeFile(join(source, name), 'unverified')
  await expect(setupSkill(root, source)).rejects.toThrow('校验失败')
  expect(network).not.toHaveBeenCalled()
  expect(await readdir(join(root, '.agents', 'skills'))).toEqual([])
})
