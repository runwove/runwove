import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { setupSkill, skillPaths } from '../packages/cli/src/setup'
import lock from '../packages/cli/src/skill-lock.json' with { type: 'json' }

vi.mock(import('node:fs/promises'), async (original) => {
  const fs = await original()
  return {
    ...fs,
    rename: vi.fn(fs.rename),
  }
})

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

async function relocated() {
  const next = join(root, '新位置 #1')
  await cp('packages/cli/skill', join(root, 'skill'), { recursive: true })
  await setupSkill(root)
  for (const name of ['skill', 'bin', 'dist'])
    await cp(join(root, name), join(next, name), { recursive: true })
  return next
}

it('recognizes an older snapshot at the same path only when all files match one revision', async ({ onTestFinished }) => {
  await cp('packages/cli/skill', join(root, 'skill'), { recursive: true })
  await setupSkill(root)
  const name = 'references/local-cli.md'
  const other = 'references/local-mcp.md'
  const old = 'previous official documentation'
  const digest = createHash('sha256').update(old).digest('hex')
  const revision = 'a'.repeat(40)
  lock.previous.push({
    revision,
    files: { ...lock.files, [name]: digest, [other]: digest },
  })
  onTestFinished(() => {
    lock.previous.pop()
  })
  await writeFile(join(target, name), old)
  await expect(setupSkill(root, undefined, true)).rejects.toThrow('备份')
  await writeFile(join(target, other), old)
  await expect(setupSkill(root)).rejects.toThrow('--upgrade')
  const result = await setupSkill(root, undefined, true)
  if (result.status !== 'upgraded')
    throw new Error('Expected an upgrade')
  expect(result.previous.revision).toBe(revision)
  expect(await readFile(join(result.backup, name), 'utf8')).toBe(old)
  expect((await setupSkill(root)).status).toBe('ready')
})

it('requires an explicit upgrade, backs up the old launcher and works without the old CLI', async () => {
  const next = await relocated()
  const launcher = 'scripts/runwove.mjs'
  const old = await readFile(join(target, launcher), 'utf8')
  await rm(join(root, 'bin'), { recursive: true })
  await expect(setupSkill(next)).rejects.toThrow('--upgrade')
  expect(await readFile(join(target, launcher), 'utf8')).toBe(old)
  const result = await setupSkill(next, undefined, true)
  if (result.status !== 'upgraded')
    throw new Error('Expected an upgrade')
  expect(result.previous.cli).toBe(join(root, 'bin/runwove.mjs'))
  expect(result.backup).toContain(join(root, '.agents', '.runwove-backup-'))
  expect(await readFile(join(result.backup, launcher), 'utf8')).toBe(old)
  expect(await readFile(join(target, launcher), 'utf8')).not.toBe(old)
  expect((await setupSkill(next, undefined, true)).status).toBe('ready')
  expect(await readdir(join(root, '.agents'))).toHaveLength(2)
  expect(network).not.toHaveBeenCalled()
})

it.each([
  'SKILL.md',
  'references/extra.md',
  'scripts/runwove.mjs',
  'extra',
])('never upgrades an installation with a local edit to %s', async (file) => {
  const next = await relocated()
  await writeFile(join(target, file), 'user content')
  await expect(setupSkill(next, undefined, true)).rejects.toThrow('备份')
  expect(await readFile(join(target, file), 'utf8')).toBe('user content')
  expect(await readdir(join(root, '.agents'))).toEqual(['skills'])
})

it('refuses a linked launcher even if the script has the expected content', async () => {
  const next = await relocated()
  const path = join(target, 'scripts/runwove.mjs')
  const other = join(root, 'shared')
  await rename(path, other)
  await symlink(other, path)
  await expect(setupSkill(next, undefined, true)).rejects.toThrow('备份')
  expect(await readFile(path)).toEqual(await readFile(other))
})

it('verifies the replacement before moving the current installation', async () => {
  const next = await relocated()
  await writeFile(join(next, 'skill/SKILL.md'), 'bad update')
  await expect(setupSkill(next, undefined, true)).rejects.toThrow('校验失败')
  expect((await setupSkill(root)).status).toBe('ready')
  expect(await readdir(join(root, '.agents'))).toEqual(['skills'])
})

it('restores the old skill when the final rename fails', async () => {
  const next = await relocated()
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rename).mockImplementationOnce(fs.rename).mockRejectedValueOnce(new Error('busy'))
  await expect(setupSkill(next, undefined, true)).rejects.toThrow('已恢复原技能')
  expect((await setupSkill(root)).status).toBe('ready')
  expect(await readdir(join(root, '.agents'))).toEqual(['skills'])
})

it('keeps both directories if another install takes the target during an upgrade', async () => {
  const next = await relocated()
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    await fs.rename(from, to)
    await mkdir(target)
    await writeFile(join(target, 'custom.md'), 'concurrent edit')
  })
  await expect(setupSkill(next, undefined, true)).rejects.toThrow('手动恢复')
  expect(await readFile(join(target, 'custom.md'), 'utf8')).toBe('concurrent edit')
  const folder = (await readdir(join(root, '.agents'))).find(name => name.startsWith('.runwove-backup-'))
  expect(await readFile(join(root, '.agents', folder!, 'runwove/SKILL.md'))).toEqual(await readFile('packages/cli/skill/SKILL.md'))
})
