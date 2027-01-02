import type { HostManifest } from '@runwove/schema'
import type { Options } from './doctor'
import type { Workflow } from './workflow'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import semver from 'semver'
import { extractZip, snapshot } from './archive'
import { diagnose, resolveValues } from './doctor'
import { fileInfo, loadWorkflow, localFile, readManifest, relativePath } from './workflow'

export function localHome() {
  return resolve(process.env.RUNWOVE_HOME || join(homedir(), '.runwove'))
}

export interface Installation {
  name: string
  version: string
  digest: string
}

function location(name: string, version: string) {
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(name) || !semver.valid(version))
    throw new Error('无效的本地包标识')
  return join(localHome(), 'packages', 'local', relativePath(name), relativePath(version))
}

async function directories(parent: string) {
  try {
    const entries = await readdir(parent, { withFileTypes: true })
    return entries.filter(e => e.isDirectory()).map(e => e.name).sort()
  }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      return []
    throw err
  }
}

export async function listWorkflows(): Promise<Installation[]> {
  const base = join(localHome(), 'packages', 'local')
  const result: Installation[] = []
  for (const name of await directories(base)) {
    for (const version of await directories(join(base, name))) {
      const [digest] = await directories(location(name, version))
      if (digest && /^[a-f0-9]{64}$/.test(digest))
        result.push({ name, version, digest })
    }
  }
  return result
}

function matchesRef(pin: Installation, query: string) {
  return query === pin.name || query === `${pin.name}@${pin.version}`
}

function installedVersion(manifest: HostManifest, digest: string) {
  return manifest.version ?? `0.0.0-local.h${digest.slice(0, 12)}`
}

function matchesManifest(pin: Installation, manifest: HostManifest) {
  return pin.name === manifest.name && (pin.version === installedVersion(manifest, pin.digest)
    || pin.version === `0.0.0-dev.h${pin.digest}`)
}

// Discovery reads only the manifest. Never use a display label to resolve a run.
export async function searchWorkflows(query?: string) {
  const matches: (Installation & { title?: string, author?: string, unreadable?: boolean })[] = []
  for (const pin of await listWorkflows()) {
    const byRef = query === undefined || matchesRef(pin, query)
    const root = join(location(pin.name, pin.version), pin.digest)
    const manifest = await readManifest(root).catch(() => undefined)
    if (!manifest || !matchesManifest(pin, manifest)) {
      if (byRef)
        matches.push({ ...pin, unreadable: true })
      continue
    }
    if (byRef || query === manifest.title)
      matches.push({ ...pin, title: manifest.title, author: manifest.author })
  }
  return matches
}

export async function openInstalled(pin: Installation) {
  if (!/^[a-f0-9]{64}$/.test(pin.digest))
    throw new Error('包摘要无效')
  const root = join(location(pin.name, pin.version), pin.digest)
  if (!(await fileInfo(root))?.isDirectory())
    throw new Error(`请用 install 恢复原包 ${pin.name}@${pin.version}（摘要 ${pin.digest}）`)
  const workflow = await loadWorkflow(root)
  if (!matchesManifest(pin, workflow.manifest) || (await snapshot(workflow)).digest !== pin.digest)
    throw new Error('本地包已改变，请恢复原版本')
  return {
    ...workflow,
    installation: { name: pin.name, version: pin.version, digest: pin.digest },
  }
}

export async function findInstalled(id: string, digest?: string) {
  const matches = (await listWorkflows()).filter(p => matchesRef(p, id))
  if (!matches.length)
    throw new Error(`未安装 ${id}`)
  if (matches.length !== 1)
    throw new Error(`请指定版本 ${matches.map(m => `${m.name}@${m.version}`).join(', ')}`)
  const pin = matches[0]!
  if (digest !== undefined && pin.digest !== digest)
    throw new Error('工作流内容已改变，请重新核对')
  return pin
}

export async function inspectInstalled(ref: string) {
  const workflow = await findInstalled(ref)
  const { manifest, stages } = await openInstalled(workflow)
  return {
    workflow,
    manifest,
    stages: [
      ...stages.keys(),
    ],
  }
}

function permissions(manifest: HostManifest) {
  const p = manifest.permissions
  const entries = {
    read: p?.filesystem?.read,
    write: p?.filesystem?.write,
    capabilities: p?.capabilities,
    tools: p?.tools,
    providers: p?.providers,
  }
  return Object.entries(entries).flatMap(([type, names]) => (names ?? []).map(name => `${type}:${name}`)).sort()
}

async function compareInstalled(pin: Installation, manifest: HostManifest) {
  const base = join(localHome(), 'packages', 'local', pin.name)
  const versions = await directories(base)
  const installed = versions.includes(pin.version)
  if (installed) {
    if (!(await directories(location(pin.name, pin.version))).includes(pin.digest))
      throw new Error(`${pin.name}@${pin.version} 已存在不同内容，请修改版本`)
    await openInstalled(pin)
  }
  const other = versions.filter(v => v !== pin.version && semver.valid(v)).sort(semver.rcompare)[0]
  const requested = permissions(manifest)
  if (!other) {
    return {
      installed,
      requested,
      added: requested,
      removed: [],
    }
  }
  const [digest] = await directories(location(pin.name, other))
  if (!digest)
    throw new Error('无法读取已安装的对照版本')
  const previous = { name: pin.name, version: other, digest }
  const original = (await openInstalled(previous)).manifest
  const before = new Set(permissions(original))
  const after = new Set(requested)
  return {
    installed,
    previous,
    changedSections: ([
      'environment',
      'dependencies',
      'requires',
      'tools',
      'views',
      'config',
      'inputs',
    ] as const)
      .filter(key => JSON.stringify(original[key]) !== JSON.stringify(manifest[key])),
    requested,
    added: requested.filter(key => !before.has(key)),
    removed: [...before].filter(key => !after.has(key)),
  }
}

interface Staged {
  workflow: Workflow
  pin: Installation
  summary: Awaited<ReturnType<typeof snapshot>>
  temp: string
  bundle: string
}

async function withStaged<T>(source: string, visit: (staged: Staged) => Promise<T>) {
  const staging = join(localHome(), 'staging')
  await mkdir(staging, { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(staging, 'pkg-'))
  try {
    const info = await lstat(source)
    let input = source
    if (info.isFile() && source.toLowerCase().endsWith('.zip')) {
      input = join(temp, 'unpacked')
      await extractZip(source, input)
    }
    const workflow = await loadWorkflow(input)
    const bundle = join(temp, 'bundle')
    const summary = await snapshot(workflow, bundle)
    const stagedWorkflow = await loadWorkflow(bundle)
    const { manifest } = stagedWorkflow
    const version = installedVersion(manifest, summary.digest)
    const pin = { name: manifest.name, version, digest: summary.digest }
    return await visit({
      pin,
      summary,
      temp,
      bundle,
      workflow: stagedWorkflow,
    })
  }
  finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function planInstall(source: string, { pin, summary, workflow }: Staged) {
  const { manifest } = workflow
  const { installed, ...changes } = await compareInstalled(pin, manifest)
  const plan = {
    operation: 'install',
    source: resolve(source),
    destination: location(pin.name, pin.version),
    workflow: pin,
    files: summary.files,
    bytes: summary.bytes,
    title: manifest.title,
    author: manifest.author,
    license: manifest.license,
    permissions: changes,
    environment: manifest.environment,
    dependencies: manifest.dependencies,
    capabilities: manifest.requires?.capabilities,
    tools: manifest.tools,
    views: manifest.views,
    config: Object.entries(manifest.config ?? {}).map(([key, field]) => ({
      key,
      title: field.title,
      type: field.type,
      scope: field.scope,
      required: field.required,
      requiredWhen: field.requiredWhen,
    })),
    scriptsExecuted: false,
    network: false,
  }
  // Repeating the same approved import is safe, including after a lost receipt.
  const planId = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
  return {
    ...plan,
    installed,
    planId,
  }
}

export async function prepareWorkflow(source: string) {
  return withStaged(source, async staged => ({
    ...await planInstall(source, staged),
    diagnostics: await diagnose(staged.workflow),
  }))
}

// Keep the author's version in the manifest. Each distinct draft gets its own immutable pin.
function draft(staged: Staged) {
  return {
    ...staged,
    pin: { ...staged.pin, version: `0.0.0-dev.h${staged.pin.digest}` },
  }
}

export async function inspectDraft(source: string, options: Options = {}) {
  return withStaged(source, async (staged) => {
    const { workflow } = staged
    const { manifest, stages } = workflow
    const diagnostics = await diagnose(workflow, options)
    return {
      plan: await planInstall(source, draft(staged)),
      manifest,
      views: Object.fromEntries(workflow.views),
      stages: [...stages].map(([id, instructions]) => ({ id, instructions })),
      inputs: resolveValues(manifest.inputs, options.inputs),
      config: resolveValues(manifest.config, options.config),
      diagnostics,
    }
  })
}

export async function installDraft(source: string, allow: string) {
  return withStaged(source, staged => install(source, allow, draft(staged)))
}

export async function installWorkflow(source: string, allow: string) {
  return withStaged(source, staged => install(source, allow, staged))
}

async function install(source: string, allow: string, staged: Staged) {
  const plan = await planInstall(source, staged)
  if (plan.planId !== allow)
    throw new Error('安装计划不匹配，请重新预览并确认')
  const { pin, summary, temp, bundle } = staged
  if (plan.installed) {
    return {
      ...pin,
      ...summary,
      reused: true,
    }
  }
  const destination = plan.destination
  const release = join(temp, 'release')
  await mkdir(release)
  await rename(bundle, join(release, pin.digest))
  await writeFile(join(release, 'source.json'), JSON.stringify({ origin: 'local', ...pin }))
  await mkdir(join(destination, '..'), { recursive: true })
  try {
    await rename(release, destination)
  }
  catch (error) {
    if (!(await fileInfo(destination))?.isDirectory())
      throw error
    if (!(await directories(destination)).includes(pin.digest))
      throw new Error(`${pin.name}@${pin.version} 已存在不同内容，请修改版本`)
    await openInstalled(pin)
    return {
      ...pin,
      ...summary,
      reused: true,
    }
  }
  return {
    ...pin,
    ...summary,
    reused: false,
  }
}

export async function uninstallWorkflow(id: string, allow?: string) {
  const pin = await findInstalled(id)
  const { listProjects } = await import('./catalog')
  const projects = await listProjects({ digest: pin.digest })
  const directory = location(pin.name, pin.version)
  const install = await lstat(directory, { bigint: true })
  const plan = {
    workflow: pin,
    projects,
    operation: 'uninstall',
    installationId: `${install.ino}-${install.ctimeNs}`,
  }
  const planId = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
  if (!allow)
    return { ...plan, planId, removed: false as const }
  if (allow !== planId)
    throw new Error('卸载计划不匹配，请重新预览并确认')

  // Only detach this version. Retained snapshots can be installed again offline.
  const parent = join(localHome(), 'uninstalled')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const target = join(parent, randomUUID())
  await localFile(localHome(), `packages/local/${pin.name}/${pin.version}/${pin.digest}/runwove.yaml`)
  await rename(directory, target)
  return {
    ...plan,
    planId,
    removed: true as const,
    restoreFrom: join(target, pin.digest),
  }
}
