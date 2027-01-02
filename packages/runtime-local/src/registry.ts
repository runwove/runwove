import type { HostManifest } from '@runwove/schema'
import type { Options } from './doctor'
import type { Installation, RegistrySource } from './origin'
import type { Workflow } from './workflow'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import semver from 'semver'
import { extractZip, snapshot } from './archive'
import { diagnose, resolveValues } from './doctor'
import { installationRef, namespace, readSource, retainedSource } from './origin'
import { openProject, projectRun } from './project'
import { fileInfo, loadWorkflow, localFile, readManifest, relativePath } from './workflow'

export function localHome() {
  return resolve(process.env.RUNWOVE_HOME || join(homedir(), '.runwove'))
}

export type { Installation } from './origin'

function folder(scope: string, name: string, version: string) {
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(name) || !semver.valid(version))
    throw new Error('无效的本地包标识')
  return `packages/${scope}/${relativePath(name)}/${relativePath(version)}`
}

function location(pin: Installation) {
  return join(localHome(), folder(namespace(pin.registry), pin.name, pin.version))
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

type Unreadable = (pin: Installation, ref: string) => void

async function installedAt(scope: string, name: string, version: string, unreadable?: Unreadable) {
  const path = folder(scope, name, version)
  const [digest] = await directories(join(localHome(), path))
  if (!digest || !/^[a-f0-9]{64}$/.test(digest))
    return
  const pin = { name, version, digest }
  if (scope === 'local')
    return pin
  try {
    const registry = await readSource(localHome(), path, pin)
    if (!registry || namespace(registry) !== scope)
      throw new Error('安装来源与目录不符')
    return { ...pin, registry }
  }
  catch (error) {
    // Discovery can show the damaged record. Resolution must never silently
    // switch to another publisher when one receipt is unreadable.
    if (!unreadable)
      throw error
    unreadable(pin, `${name}@${version}~${scope}`)
  }
}

async function candidates(ref?: string, unreadable?: Unreadable) {
  const base = join(localHome(), 'packages')
  const result: Installation[] = []
  const match = ref === undefined
    ? undefined
    : /^([a-z0-9][a-z0-9._-]{0,79})(?:@([^~]+)(?:~(local|[a-f0-9]{64}))?)?$/.exec(ref)
  if (ref !== undefined && (!match || (match[2] && !semver.valid(match[2]))))
    return result
  const scopes = match?.[3]
    ? [match[3]]
    : (await directories(base)).filter(item => /^(?:local|[a-f0-9]{64})$/.test(item))
  for (const scope of scopes) {
    const names = match
      ? [match[1]!]
      : await directories(join(base, scope))
    for (const name of names) {
      const versions = match?.[2]
        ? [match[2]]
        : await directories(join(base, scope, name))
      for (const version of versions) {
        const pin = await installedAt(scope, name, version, unreadable)
        if (pin)
          result.push(pin)
      }
    }
  }
  return result
}

export function listWorkflows() {
  return candidates()
}

function matchesRef(pin: Installation, query: string, ref = installationRef(pin)) {
  return query === pin.name || query === `${pin.name}@${pin.version}` || query === ref
}

function installedVersion(manifest: HostManifest, digest: string) {
  return manifest.version ?? `0.0.0-local.h${digest.slice(0, 12)}`
}

function matchesManifest(pin: Installation, manifest: HostManifest) {
  return (!pin.registry || pin.registry.author === manifest.author) && pin.name === manifest.name && (pin.version === installedVersion(manifest, pin.digest)
    || pin.version === `0.0.0-dev.h${pin.digest}`)
}

// Discovery reads only the receipt and manifest. Never use a display label to resolve a run.
export async function searchWorkflows(query?: string) {
  const matches: (Installation & { ref: string, title?: string, author?: string, unreadable?: boolean })[] = []
  const pins = await candidates(undefined, (pin, ref) => {
    if (query === undefined || matchesRef(pin, query, ref))
      matches.push({ ...pin, ref, unreadable: true })
  })
  for (const pin of pins) {
    const byRef = query === undefined || matchesRef(pin, query)
    const root = join(location(pin), pin.digest)
    const manifest = await readManifest(root).catch(() => undefined)
    if (!manifest || !matchesManifest(pin, manifest)) {
      if (byRef) {
        matches.push({
          ...pin,
          ref: installationRef(pin),
          unreadable: true,
        })
      }
      continue
    }
    if (byRef || query === manifest.title) {
      matches.push({
        ...pin,
        ref: installationRef(pin),
        title: manifest.title,
        author: manifest.author,
      })
    }
  }
  return matches
}

export async function openInstalled(pin: Installation) {
  if (!/^[a-f0-9]{64}$/.test(pin.digest))
    throw new Error('包摘要无效')
  const root = join(location(pin), pin.digest)
  if (!(await fileInfo(root))?.isDirectory()) {
    if (await fileInfo(location(pin)))
      throw new Error('本地同版本安装不完整或摘要冲突，请先检查安装目录')
    throw new Error(`请用 restore 检查并恢复原包 ${pin.name}@${pin.version}（摘要 ${pin.digest}）`)
  }
  if (pin.registry) {
    const scope = namespace(pin.registry)
    const source = await readSource(localHome(), folder(scope, pin.name, pin.version), pin)
    if (namespace(source) !== scope)
      throw new Error('安装来源与目录不符')
  }
  const workflow = await loadWorkflow(root)
  if (!matchesManifest(pin, workflow.manifest) || (await snapshot(workflow)).digest !== pin.digest)
    throw new Error('本地包已改变，请恢复原版本')
  return {
    ...workflow,
    installation: {
      name: pin.name,
      version: pin.version,
      digest: pin.digest,
      ...pin.registry && { registry: pin.registry },
    },
  }
}

// This is deliberately independent of status(). A missing package must not
// expose unverified task instructions or require a new run to see the pin.
export async function projectPackage(project: string) {
  const ctx = await openProject(project)
  const { projectId, runId, requestId, revision, workflow } = await projectRun(ctx)
  const { name, version, digest, registry } = workflow
  if (!/^[a-f0-9]{64}$/.test(digest))
    throw new Error('项目工作流摘要无效')
  const pin: Installation = { name, version, digest }
  if (registry)
    pin.registry = { origin: registry.origin, author: registry.author }
  const ref = installationRef(pin)
  const target = {
    root: ctx.root,
    projectId,
    runId,
    requestId,
    revision,
    workflow: pin,
    ref,
  }
  // A damaged or conflicting installation is not an empty destination.
  if (await fileInfo(location(pin))) {
    await openInstalled(pin)
    return { ...target, status: 'ready' as const }
  }
  return { ...target, status: 'missing' as const }
}

export async function retainedPackage(pin: Installation) {
  const home = localHome()
  const parent = join(home, 'uninstalled')
  if (!(await fileInfo(parent))?.isDirectory() || !/^[a-f0-9]{64}$/.test(pin.digest))
    return
  for (const id of await directories(parent)) {
    if (!/^[a-f0-9-]{36}$/.test(id))
      continue
    const path = join(parent, id, pin.digest)
    if (!(await fileInfo(path))?.isDirectory())
      continue
    // Several services may have distributed byte-identical archives.
    const source = await readSource(home, `uninstalled/${id}`, pin).catch(() => null)
    if (source !== null && namespace(source) === namespace(pin.registry))
      return path
  }
}

export async function findInstalled(id: string, digest?: string) {
  if (typeof id !== 'string' || !id)
    throw new Error('缺少本地包标识')
  const matches = await candidates(id)
  if (!matches.length)
    throw new Error(`未安装 ${id}`)
  const selected = digest === undefined
    ? matches
    : matches.filter(pin => pin.digest === digest)
  if (!selected.length)
    throw new Error('工作流内容已改变，请重新核对')
  if (selected.length !== 1)
    throw new Error('请指定版本和安装来源，使用 list --json 选择对应的 ref')
  return selected[0]!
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
  const scope = namespace(pin.registry)
  const base = join(localHome(), 'packages', scope, pin.name)
  const versions = await directories(base)
  const installed = versions.includes(pin.version)
  if (installed) {
    if (!(await directories(location(pin))).includes(pin.digest))
      throw new Error(`${pin.name}@${pin.version} 已存在不同内容，请修改版本`)
    await openInstalled(pin)
  }
  const requested = permissions(manifest)
  const others = versions.filter(v => v !== pin.version && semver.valid(v)).sort(semver.rcompare)
  let previous: Installation | undefined
  let original: HostManifest | undefined
  for (const version of others) {
    const candidate = await installedAt(scope, pin.name, version)
    if (!candidate)
      throw new Error('无法读取已安装的对照版本')
    const prior = await openInstalled(candidate)
    if (prior.manifest.author === manifest.author) {
      previous = candidate
      original = prior.manifest
      break
    }
  }
  if (!previous || !original) {
    return {
      installed,
      requested,
      added: requested,
      removed: [],
    }
  }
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

async function withStaged<T>(source: string, visit: (staged: Staged) => Promise<T>, registry?: RegistrySource) {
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
    const pin: Installation = { name: manifest.name, version, digest: summary.digest }
    const origin = registry ?? await retainedSource(localHome(), source, pin)
    if (origin) {
      namespace(origin)
      if (origin.author !== manifest.author)
        throw new Error('包内作者与注册中心来源不符')
      pin.registry = { origin: origin.origin, author: origin.author }
    }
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
    destination: location(pin),
    ref: installationRef(pin),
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

export async function prepareWorkflow(source: string, registry?: RegistrySource) {
  return withStaged(source, async staged => ({
    ...await planInstall(source, staged),
    diagnostics: await diagnose(staged.workflow),
  }), registry)
}

// Keep the author's version in the manifest. Each distinct draft gets its own immutable pin.
function draft(staged: Staged) {
  return {
    ...staged,
    pin: { name: staged.pin.name, digest: staged.pin.digest, version: `0.0.0-dev.h${staged.pin.digest}` },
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

export async function installWorkflow(source: string, allow: string, registry?: RegistrySource) {
  return withStaged(source, staged => install(source, allow, staged), registry)
}

async function install(source: string, allow: string, staged: Staged) {
  const plan = await planInstall(source, staged)
  if (plan.planId !== allow)
    throw new Error('安装计划不匹配，请重新预览并确认')
  const { pin, summary, temp, bundle } = staged
  const receipt = {
    ...pin,
    ...summary,
    ref: plan.ref,
  }
  if (plan.installed)
    return { ...receipt, reused: true }
  const destination = plan.destination
  const release = join(temp, 'release')
  await mkdir(release)
  await rename(bundle, join(release, pin.digest))
  await writeFile(join(release, 'source.json'), JSON.stringify({
    origin: pin.registry ? 'registry' : 'local',
    ...pin,
  }))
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
    return { ...receipt, reused: true }
  }
  return { ...receipt, reused: false }
}

export async function uninstallWorkflow(id: string, allow?: string) {
  const pin = await findInstalled(id)
  const { listProjects } = await import('./catalog')
  const projects = await listProjects({
    digest: pin.digest,
    ref: installationRef(pin),
  })
  const directory = location(pin)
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
  await localFile(localHome(), `${folder(namespace(pin.registry), pin.name, pin.version)}/${pin.digest}/runwove.yaml`)
  await rename(directory, target)
  return {
    ...plan,
    planId,
    removed: true as const,
    restoreFrom: join(target, pin.digest),
  }
}
