import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { setupSkill } from '../packages/cli/src/setup'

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

it('only accepts pinned Markdown and leaves no discoverable partial skill', async () => {
  network.mockImplementation(async () => new Response('unverified'))
  await expect(setupSkill(root)).rejects.toThrow('校验失败')
  expect(network).toHaveBeenCalledTimes(3)
  for (const [url, init] of network.mock.calls) {
    expect(url).toMatch(/^https:\/\/api\.github\.com\/repos\/runwove\/skills\/contents\/skills\/runwove\/.+\.md\?ref=[a-f0-9]{40}$/)
    expect(init.redirect).toBe('error')
  }
  expect(await readdir(join(root, '.agents', 'skills'))).toEqual([])
  expect(await readdir(join(root, '.agents'))).toEqual(['skills'])
})

it('offers an offline source when GitHub is unreachable without publishing partial files', async () => {
  network.mockRejectedValue(new Error('network unavailable'))
  await expect(setupSkill(root)).rejects.toThrow('--source')
  expect(await readdir(join(root, '.agents', 'skills'))).toEqual([])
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
