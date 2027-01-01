import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import semver from 'semver'
import { extractZip, snapshot } from './archive'
import { fileInfo, loadWorkflow, localFile, relativePath } from './workflow'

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

export async function openInstalled(pin: Installation) {
  if (!/^[a-f0-9]{64}$/.test(pin.digest))
    throw new Error('包摘要无效')
  const root = join(location(pin.name, pin.version), pin.digest)
  if (!(await fileInfo(root))?.isDirectory())
    throw new Error(`请用 install 恢复原包 ${pin.name}@${pin.version}（摘要 ${pin.digest}）`)
  const workflow = await loadWorkflow(root)
  if ((await snapshot(workflow)).digest !== pin.digest)
    throw new Error('本地包已改变，请恢复原版本')
  return workflow
}

export async function findInstalled(id: string) {
  const matches = (await listWorkflows()).filter(p => p.name === id || `${p.name}@${p.version}` === id)
  if (!matches.length)
    throw new Error(`未安装 ${id}`)
  if (matches.length !== 1)
    throw new Error(`请指定版本 ${matches.map(m => `${m.name}@${m.version}`).join(', ')}`)
  return matches[0]!
}

export async function installWorkflow(source: string) {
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
    const { manifest } = await loadWorkflow(bundle)
    const version = manifest.version ?? `0.0.0-local.h${summary.digest.slice(0, 12)}`
    const pin = { name: manifest.name, version, digest: summary.digest }
    const destination = location(pin.name, version)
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
        throw new Error(`${pin.name}@${version} 已存在不同内容，请修改版本`)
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
  finally {
    await rm(temp, { recursive: true, force: true })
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
