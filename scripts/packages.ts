import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { skillFiles, skillPaths } from '../packages/cli/src/setup'

export const execute = promisify(execFile)
export const pnpm = process.env.npm_execpath ?? 'pnpm'
const packages = new Map([
  ['@runwove/schema', 'schema'],
  ['@runwove/runtime-local', 'runtime-local'],
  ['@runwove/mcp', 'mcp'],
  ['runwove', 'cli'],
])

interface Project {
  name: string
  version: string
  private: boolean
}

interface Packed {
  filename: string
  files: { path: string }[]
  manifest: {
    name: string
    version: string
    private?: boolean
    description: string
    repository: { url: string, directory: string }
    homepage: string
    bugs: { url: string }
    license: string
    engines: { node: string }
    publishConfig: { access: string }
    dependencies: Record<string, string>
    bin?: { runwove: string }
    exports?: { '.': { types: string, import: string } }
  }
}

export function checkWorkspace(projects: Project[], tag?: string) {
  const version = projects.find(p => p.name === 'runwove-monorepo')?.version
  assert.ok(version, 'Missing workspace root')
  const actual = projects.filter(p => !p.private).map(p => p.name).sort()
  assert.deepEqual(actual, [
    ...packages.keys(),
  ].sort(), 'Unexpected public package set')
  for (const project of projects)
    assert.equal(project.version, version, `Version mismatch for ${project.name}`)
  if (tag !== undefined) {
    assert.notEqual(version, '0.0.0', 'Refusing to publish the placeholder version')
    assert.equal(tag, `v${version}`, 'Release tag does not match the workspace')
  }
  return version
}

function checkPackage(pack: Packed, name: string, version: string) {
  const { manifest: m } = pack
  assert.equal(m.name, name)
  assert.equal(m.version, version)
  assert.ok(!m.private && m.description && m.homepage && m.bugs.url && m.engines.node)
  assert.equal(m.publishConfig.access, 'public')
  assert.equal(m.repository.url, 'git+https://github.com/runwove/runwove.git')
  assert.equal(m.repository.directory, `packages/${packages.get(name)}`)
  const files = new Set(pack.files.map(item => item.path))
  for (const path of ['package.json', 'README.md', 'dist/index.mjs'])
    assert.ok(files.has(path), `${name} missing ${path}`)
  assert.equal(m.license, 'MIT')
  assert.ok(files.has('LICENSE'), `Missing LICENSE in ${name}`)
  const cli = name === 'runwove'
  const skill = skillPaths.map(path => `skill/${path}`)
  for (const path of files) {
    const shared = /^(?:package\.json|README\.md|LICENSE|dist\/(?:_chunks\/)?[\w-]+(?:\.d\.mts|\.mjs))$/
    const client = /^(?:bin\/runwove\.mjs|web\/(?:index\.html|example\.zip|assets\/[\w-]+\.(?:css|js)))$/
    assert.ok(shared.test(path) || (cli && (client.test(path) || skill.includes(path))), `Unexpected file in ${name}: ${path}`)
  }
  if (cli) {
    assert.equal(m.bin?.runwove, './bin/runwove.mjs')
    for (const path of [
      'bin/runwove.mjs',
      'web/index.html',
      'web/example.zip',
      ...skill,
    ])
      assert.ok(files.has(path), `Missing CLI file ${path}`)
  }
  else {
    assert.equal(m.exports?.['.'].import, './dist/index.mjs')
    assert.equal(m.exports?.['.'].types, './dist/index.d.mts')
    assert.ok(files.has('dist/index.d.mts'))
  }
  for (const [dep, range] of Object.entries(m.dependencies)) {
    assert.ok(!/^(?:workspace|link|file):/.test(range), `Unresolved dependency ${dep}`)
    if (dep.startsWith('@runwove/') || dep.startsWith('runwove')) {
      assert.ok(packages.has(dep), `Private dependency ${dep}`)
      assert.equal(range, version, `Incorrect version for ${dep}`)
    }
  }
}

export async function packPublic(destination: string, tag?: string) {
  const { stdout } = await execute(pnpm, [
    '-r',
    'list',
    '--depth',
    '-1',
    '--json',
  ])
  const projects: Project[] = JSON.parse(stdout)
  const version = checkWorkspace(projects, tag)
  await skillFiles('packages/cli/skill')
  const result: Packed[] = []
  for (const [name, folder] of packages) {
    const { stdout } = await execute(pnpm, [
      '-C',
      `packages/${folder}`,
      'pack',
      '--json',
      '--pack-destination',
      destination,
    ])
    const packed: Packed = JSON.parse(stdout)
    checkPackage(packed, name, version)
    console.log(`${name}@${version} · ${packed.files.length} files`)
    result.push({
      ...packed,
      filename: basename(packed.filename),
    })
  }
  return result
}

export async function writePreview(destination: string) {
  const packs = await packPublic(destination, process.env.RUNWOVE_RELEASE_TAG)
  const files = Object.fromEntries(packs.map(p => [p.manifest.name, `file:./${p.filename}`]))
  const { runwove, ...overrides } = files
  if (process.env.RUNWOVE_SKILL_SOURCE)
    await skillFiles(process.env.RUNWOVE_SKILL_SOURCE)
  const config = {
    name: 'runwove-preview',
    scripts: { 'setup:skill': 'runwove setup' },
    private: true,
    dependencies: { runwove },
  }
  await writeFile(join(destination, 'package.json'), `${JSON.stringify(config, null, 2)}\n`)
  await writeFile(join(destination, 'pnpm-workspace.yaml'), `overrides:\n${Object.entries(overrides).map(([name, spec]) => `  '${name}': ${spec}`).join('\n')}\n`)
  await writeFile(join(destination, 'README.md'), await readFile('scripts/preview.md'))
  await execute(pnpm, [
    'install',
    '--lockfile-only',
    '--ignore-scripts',
    '--no-frozen-lockfile',
  ], { cwd: destination })
}
