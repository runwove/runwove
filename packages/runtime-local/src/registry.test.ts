import { Buffer } from 'node:buffer'
import { createWriteStream } from 'node:fs'
import { chmod, cp, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ZipFile } from 'yazl'
import { packWorkflow } from './archive'
import { createProject } from './project'
import { findInstalled, inspectInstalled, installWorkflow, listWorkflows, openInstalled, prepareWorkflow, searchWorkflows, uninstallWorkflow } from './registry'

let dir: string
const example = 'examples/video-production'

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'runwove-registry-'))
  vi.stubEnv('RUNWOVE_HOME', dir)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

it('installs identical snapshots from directory and ZIP under concurrent writers', async () => {
  const source = join(dir, 'sample')
  await cp(example, source, { recursive: true })
  await writeFile(join(source, '.env'), 'private')
  await writeFile(join(source, '成片.mp4'), 'private movie')
  const zip = join(dir, 'example.zip')
  const packed = await packWorkflow(source, zip)
  expect(packed.files).toEqual(['WORKFLOW.md', 'runwove.yaml', 'skills/writing/SKILL.md'])
  await expect(packWorkflow(source, zip)).rejects.toThrow(/已存在/)
  const plans = await Promise.all([
    prepareWorkflow(zip),
    prepareWorkflow(source),
  ])
  const installed = await Promise.all([
    installWorkflow(zip, plans[0].planId),
    installWorkflow(source, plans[1].planId),
  ])
  expect(installed.filter(p => p.reused)).toHaveLength(1)
  const pin = await findInstalled('video-production@1.2.0')
  expect(pin.digest).toBe(packed.digest)
  expect(await listWorkflows()).toEqual([pin])
  const original = await openInstalled(pin)
  await writeFile(join(source, 'WORKFLOW.md'), `${await readFile(join(source, 'WORKFLOW.md'), 'utf8')}\nchanged`)
  await expect(prepareWorkflow(source)).rejects.toThrow(/不同内容/)
  expect(await openInstalled(pin)).toEqual(original)
  const manifest = join(source, 'runwove.yaml')
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('1.2.0', '1.3.0'))
  await installWorkflow(source, (await prepareWorkflow(source)).planId)
  await expect(findInstalled('video-production')).rejects.toThrow(/指定版本/)
  expect(await openInstalled(pin)).toEqual(original)
  const file = join(original.root, 'WORKFLOW.md')
  await chmod(file, 0o600)
  await writeFile(file, `${await readFile(file, 'utf8')}changed`)
  await expect(openInstalled(pin)).rejects.toThrow(/已改变/)
  expect(await readdir(join(dir, 'staging'))).toEqual([])
})

it('keeps every exact title match distinct and verifies only the selected package', async () => {
  const source = join(dir, 'sample')
  await cp(example, source, { recursive: true })
  const path = join(source, 'runwove.yaml')
  const manifest = await readFile(path, 'utf8')
  async function add(name: string, author: string) {
    await writeFile(path, `${manifest.replace('name: video-production', `name: ${name}`)}\nauthor: ${author}\n`)
    const plan = await prepareWorkflow(source)
    expect(plan.title).toBe('视频制作')
    await installWorkflow(source, plan.planId)
    return {
      ...plan.workflow,
      ref: plan.ref,
      title: plan.title,
      author,
    }
  }
  const first = await add('clips', '甲')
  const second = await add('shorts', '乙')
  expect(await searchWorkflows('视频制作')).toEqual([first, second])
  expect(await searchWorkflows('视频')).toEqual([])
  expect(await searchWorkflows('shorts')).toEqual([second])
  expect(await searchWorkflows('clips@1.2.0')).toEqual([first])
  await expect(inspectInstalled('视频制作')).rejects.toThrow(/未安装/)
  const { root } = await openInstalled(first)
  await rm(join(root, 'WORKFLOW.md'))
  expect(await searchWorkflows('视频制作')).toEqual([first, second])
  await expect(inspectInstalled('clips')).rejects.toThrow()
  await rm(join(root, 'runwove.yaml'))
  expect(await searchWorkflows('视频制作')).toEqual([second])
  expect(await searchWorkflows('clips')).toMatchObject([
    { unreadable: true },
  ])
  expect((await inspectInstalled('shorts')).manifest.author).toBe('乙')
})

it('does not present a moved installation under the wrong version', async () => {
  const plan = await prepareWorkflow(example)
  await installWorkflow(example, plan.planId)
  await rename(plan.destination, join(plan.destination, '..', '1.3.0'))
  expect(await searchWorkflows('视频制作')).toEqual([])
  await expect(inspectInstalled('video-production@1.3.0')).rejects.toThrow(/已改变/)
})

it('refuses a replacement with the same name and version after inspection', async () => {
  const source = join(dir, 'source')
  await cp(example, source, { recursive: true })
  await installWorkflow(source, (await prepareWorkflow(source)).planId)
  const ref = 'video-production@1.2.0'
  const { workflow } = await inspectInstalled(ref)
  await uninstallWorkflow(ref, (await uninstallWorkflow(ref)).planId)
  await writeFile(join(source, 'README.md'), 'changed')
  await installWorkflow(source, (await prepareWorkflow(source)).planId)
  await expect(findInstalled(ref, workflow.digest)).rejects.toThrow(/已改变/)
  expect((await inspectInstalled(ref)).workflow.digest).not.toBe(workflow.digest)
})

it.each([
  ['case', '重复'],
  ['link', '链接'],
  ['nested', '包路径'],
  ['parent', 'invalid relative path'],
  ['checksum', '校验失败'],
  ['oversize', '体积超限'],
])('rejects %s ZIP entries without activating or leaking temporary files', async (kind, message) => {
  const zip = new ZipFile()
  const path = join(dir, 'invalid.zip')
  zip.addBuffer(Buffer.from('sample'), 'aa/content', {
    mode: kind === 'link'
      ? 0o120777
      : 0o100644,
    compress: false,
  })
  if (kind === 'case')
    zip.addBuffer(Buffer.from('sample'), 'AA/content')
  if (kind === 'nested')
    zip.addBuffer(Buffer.from('sample'), 'inner.zip')
  const done = pipeline(zip.outputStream, createWriteStream(path))
  zip.end()
  await done
  const bytes = await readFile(path)
  if (kind === 'parent')
    bytes.write('..', bytes.lastIndexOf('aa/content'))
  if (kind === 'checksum')
    bytes.write('x', bytes.indexOf('sample'))
  if (kind === 'oversize') {
    const central = bytes.indexOf('PK\x01\x02')
    bytes.writeUInt32LE(150000000, central + 20)
    bytes.writeUInt32LE(150000000, central + 24)
  }
  await writeFile(path, bytes)
  await expect(prepareWorkflow(path)).rejects.toThrow(message)
  expect(await listWorkflows()).toEqual([])
  expect(await readdir(join(dir, 'staging'))).toEqual([])
})

it('binds installation to the reviewed source, permissions and content without activating it early', async () => {
  const source = join(dir, 'sample')
  await cp(example, source, { recursive: true })
  const plan = await prepareWorkflow(source)
  expect(plan.installed).toBe(false)
  expect(plan.permissions.added).toContain('read:user-selected')
  expect(plan.scriptsExecuted).toBe(false)
  expect(plan.network).toBe(false)
  expect(plan.diagnostics.findings.some(f => f.field === 'inputs.topic')).toBe(true)
  expect(await listWorkflows()).toEqual([])
  expect(await readdir(join(dir, 'staging'))).toEqual([])
  await expect(installWorkflow(example, plan.planId)).rejects.toThrow(/计划不匹配/)
  const file = join(source, 'WORKFLOW.md')
  const raw = await readFile(file, 'utf8')
  await writeFile(file, `${raw}\nChanged`)
  await expect(installWorkflow(source, plan.planId)).rejects.toThrow(/计划不匹配/)
  expect(await listWorkflows()).toEqual([])
  await writeFile(file, raw)
  const first = await installWorkflow(source, plan.planId)
  expect((await installWorkflow(source, plan.planId)).reused).toBe(true)
  const manifest = join(source, 'runwove.yaml')
  const v2 = (await readFile(manifest, 'utf8')).replace('1.2.0', '1.3.0').replace('user-selected', 'other')
  await writeFile(manifest, v2)
  const upgrade = await prepareWorkflow(source)
  expect(upgrade.permissions.previous?.digest).toEqual(first.digest)
  expect(upgrade.permissions.added).toEqual(['read:other'])
  expect(upgrade.permissions.removed).toEqual(['read:user-selected'])
  await writeFile(manifest, v2.replace('other', 'more'))
  await expect(installWorkflow(source, upgrade.planId)).rejects.toThrow(/计划不匹配/)
  expect(await listWorkflows()).toEqual([plan.workflow])
})

it('refuses to package or install a project as a workflow even with declared media', async () => {
  const source = join(dir, 'project')
  await cp(example, source, { recursive: true })
  await createProject(source)
  await writeFile(join(source, 'final.mp4'), 'private')
  const manifest = join(source, 'runwove.yaml')
  await writeFile(manifest, `${await readFile(manifest, 'utf8')}resources: { movie: ./final.mp4 }\n`)
  await expect(packWorkflow(source, join(dir, 'bad.zip'))).rejects.toThrow(/项目目录/)
  await expect(prepareWorkflow(source)).rejects.toThrow(/项目目录/)
})
