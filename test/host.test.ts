import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diagnose, loadWorkflow, packWorkflow } from '@runwove/runtime-local'
import { parseManifest } from '@runwove/schema'
import { expect, it } from 'vitest'

const base = `schemaVersion: 1
kind: workflow
name: sample
runtime: { mode: host }
entry: WORKFLOW.md
`

it.each([
  'kind: tool',
  'version: bogus',
  'environment: {packageManager: pnpm@latest}',
  'unknown: field',
  'inputs: {key: {type: secret, title: Key, default: token}}',
  'permissions: {tools: [missing]}',
  'outputs: {video: {type: file, artifact: missing}}',
  'config: {x: {scope: user, type: string, title: X, requiredWhen: {x: ok}}}',
  'config: {x: {scope: user, type: string, title: X, requiredWhen: {missing: ok}}}',
  'config: {x: {scope: user, type: integer, title: X, default: 1.5}}',
  'resources: {constructor: example}',
  'skills: {a: &a foo, b: *a}',
  'title: !!js/function example',
])('rejects unsupported manifest data %s', (extra) => {
  expect(() => parseManifest(base + extra)).toThrow()
})

it('checks references without executing any package code', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'runwove-test-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const manifest = join(dir, 'runwove.yaml')
  const entry = join(dir, 'WORKFLOW.md')
  await writeFile(entry, '## script\nWrite\n```\n## script\n```')
  await writeFile(manifest, base)
  expect([
    ...(await loadWorkflow(manifest)).stages.keys(),
  ]).toEqual(['script'])
  await writeFile(manifest, `${base}config: {x: {type: string, title: X, scope: user, stage: unknown}}`)
  await expect(loadWorkflow(dir)).rejects.toThrow(/未知阶段/)
  for (const path of [
    '../outside',
    '/tmp/outside',
    'C:/outside',
    'a/../b',
    'x\\y',
  ]) {
    await writeFile(manifest, `${base}skills: {writing: '${path}'}`)
    await expect(loadWorkflow(dir)).rejects.toThrow(/路径/)
  }
  await symlink(dir, join(dir, 'link'), 'junction')
  await writeFile(manifest, `${base}skills: {writing: link/WORKFLOW.md}`)
  await expect(loadWorkflow(dir)).rejects.toThrow(/链接/)
  await writeFile(manifest, base)
  await writeFile(entry, '## script\nWrite\n## script\nAgain')
  await expect(loadWorkflow(dir)).rejects.toThrow(/重复/)
})

it('blocks only the requested stage for conditional requirements', async () => {
  const workflow = await loadWorkflow('examples/video-production')
  const inputs = { topic: 'Flash Share' }
  const first = await diagnose(workflow, { inputs })
  expect(first.ready).toBe(true)
  expect(first.findings).toContainEqual(expect.objectContaining({ field: 'config.voiceId', severity: 'later' }))
  const stage = 'narration'
  expect((await diagnose(workflow, { inputs, stage })).ready).toBe(false)
  expect((await diagnose(workflow, {
    inputs,
    stage,
    config: { voiceMode: 'none' },
  })).ready).toBe(true)
  await expect(diagnose(workflow, {
    config: { voiceSpeed: 0 },
  })).rejects.toThrow(/voiceSpeed/)
  await expect(diagnose(workflow, { stage: 'invalid' })).rejects.toThrow(/未知/)
})

it('inspects staged pnpm locks while leaving earlier tasks accessible', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'runwove-lock-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'WORKFLOW.md'), '## script\nWrite\n## render\nBuild')
  await writeFile(join(dir, 'runwove.yaml'), `${base}
environment: {packageManager: pnpm@12.31.0}
dependencies:
  packages: {manifest: package.json, lockfile: pnpm-lock.yaml, stage: render}
`)
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    dependencies: { yaml: '^2' },
    scripts: { prepare: 'exit 1' },
  }))
  const lock = join(dir, 'pnpm-lock.yaml')
  const contents = `---
lockfileVersion: '9.0'
importers:
  .:
    packageManagerDependencies:
      pnpm: {version: 12.31.0}
---
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      yaml: {specifier: '^2', version: '2.9.1'}
`
  await writeFile(lock, contents)
  const workflow = await loadWorkflow(dir)
  const first = await diagnose(workflow)
  expect(first.ready).toBe(true)
  expect(first.findings).toContainEqual(expect.objectContaining({
    severity: 'later',
    message: expect.stringContaining('已核对'),
  }))
  await expect(packWorkflow(dir, join(dir, 'sample.zip'))).rejects.toThrow('锁文件')
  await writeFile(lock, `${contents}
packages:
  yaml@2.9.1:
    resolution: {integrity: sha512-${'A'.repeat(86)}==}
snapshots:
  yaml@2.9.1: {}
`)
  const packed = await packWorkflow(dir, join(dir, 'sample.zip'))
  expect(packed.files).toEqual([
    'WORKFLOW.md',
    'package.json',
    'pnpm-lock.yaml',
    'runwove.yaml',
  ])
  for (const invalid of [
    contents.replace('^2', '^3'),
    contents.replace('12.31.0', '12.0.0'),
    'not a lock',
  ]) {
    await writeFile(lock, invalid)
    const result = await diagnose(workflow, { stage: 'render' })
    expect(result.ready).toBe(false)
    expect(result.findings).toContainEqual(expect.objectContaining({
      severity: 'blocking',
      field: 'dependencies.packages',
      message: expect.stringMatching(/不一致|有效的/),
    }))
  }
})

it('locates authoring errors without echoing YAML values', () => {
  const invalid = `${base.trim()}\nname: private-text\n`
  expect(() => parseManifest(invalid)).toThrow(/第 6 行，第 1 列/)
  expect(() => parseManifest(invalid)).not.toThrow(/private-text/)
  expect(() => parseManifest('schemaVersion: 1\n')).toThrow(/kind/)
})
