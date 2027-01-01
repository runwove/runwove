import type { Workflow } from './workflow'
import { readFile } from 'node:fs/promises'
import semver from 'semver'
import { parseAllDocuments, stringify } from 'yaml'
import { localFile } from './workflow'

function map(value: unknown, message = '依赖锁格式无效'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(message)
  return value as Record<string, unknown>
}

function fields(value: unknown, allowed: string[]) {
  const result = map(value)
  if (Object.keys(result).some(key => !allowed.includes(key)))
    throw new Error('仅支持单项目 npm registry 依赖，不支持自定义解析、补丁或其他来源')
  return result
}

function reference(name: string, version: unknown) {
  if (name.length > 214 || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
    || name.split('/').some(part => ['node_modules', 'constructor', 'prototype'].includes(part) || part.endsWith('.'))
    || typeof version !== 'string' || semver.valid(version) !== version) {
    throw new Error('仅支持锁定精确版本的普通 npm 包，暂不支持别名、路径或 peer 变体')
  }
  return `${name}@${version}`
}

async function read(root: string, manifest: string, lockfile: string) {
  try {
    const metadata = await localFile(root, manifest, 256 * 1024)
    const pkg = map(JSON.parse(await readFile(metadata, 'utf8')))
    const file = await localFile(root, lockfile, 4 * 1024 * 1024)
    const docs = parseAllDocuments(await readFile(file, 'utf8'), { prettyErrors: false, stringKeys: true })
    if (!docs.length || docs.length > 2 || docs.some(doc => doc.errors.length || doc.warnings.length || doc.get('lockfileVersion') !== '9.0'))
      throw new Error('无效的锁文件')
    const pinned = docs.length === 2
      ? docs[0]!.getIn([
          'importers',
          '.',
          'packageManagerDependencies',
          'pnpm',
          'version',
        ])
      : undefined
    if (docs.length === 2 && (typeof pinned !== 'string' || semver.valid(pinned) !== pinned))
      throw new Error('无效的锁文件')
    return {
      pkg,
      pinned,
      lock: docs.at(-1)!.toJS({ maxAliasCount: 0 }) as unknown,
    }
  }
  catch {
    throw new Error('需要有效的 package.json 和 pnpm v9 格式锁文件')
  }
}

// Rebuild a registry-only install input. Never pass author scripts, pnpm config,
// manager downloads, alternate tarballs or filesystem references to pnpm.
export async function dependencyInputs({ root, manifest }: Workflow) {
  const paths = manifest.dependencies?.packages
  if (!paths)
    throw new Error('工作流没有声明包依赖')
  const { pkg, pinned, lock } = await read(root, paths.manifest, paths.lockfile)
  const manager = manifest.environment?.packageManager ?? pkg.packageManager ?? (pinned
    ? `pnpm@${pinned}`
    : undefined)
  if (manager !== undefined && (typeof manager !== 'string' || !/^pnpm@12\.\d+\.\d+$/.test(manager)
    || (pkg.packageManager !== undefined && manager !== pkg.packageManager) || (pinned && manager !== `pnpm@${pinned}`))) {
    throw new Error('包管理器版本不一致或不受支持，请使用 pnpm 12 精确版本')
  }
  const data = fields(lock, [
    'lockfileVersion',
    'settings',
    'importers',
    'packages',
    'snapshots',
  ])
  const settings = fields(data.settings ?? {}, ['autoInstallPeers', 'excludeLinksFromLockfile'])
  if (Object.values(settings).some(v => typeof v !== 'boolean'))
    throw new Error('依赖锁设置无效')
  const groups = ['dependencies', 'devDependencies']
  const importer = fields(fields(data.importers, ['.'])['.'], groups)
  const declarations: Record<string, unknown> = {}
  const required = new Set<string>()
  if (pkg.optionalDependencies || pkg.peerDependencies || pkg.pnpm || pkg.workspaces)
    throw new Error('暂不支持可选依赖、peer 依赖、包级 pnpm 配置或工作区')
  for (const group of groups) {
    const declared = map(pkg[group] ?? {})
    const locked = map(importer[group] ?? {})
    const mismatch = new Error(`${group} 清单和锁文件不一致`)
    if (Object.keys(declared).length !== Object.keys(locked).length)
      throw mismatch
    for (const [name, spec] of Object.entries(declared)) {
      if (!Object.hasOwn(locked, name))
        throw mismatch
      const { specifier, version } = fields(locked[name], ['specifier', 'version'])
      required.add(reference(name, version))
      if (typeof spec !== 'string' || spec !== specifier || spec.length > 256 || !semver.satisfies(String(version), spec))
        throw mismatch
    }
    declarations[group] = declared
  }
  const packages = map(data.packages, '已核对直接依赖，缺少 packages 完整性记录')
  const snapshots = map(data.snapshots)
  if (!required.size || Object.keys(packages).length > 512)
    throw new Error('依赖环境需包含 1 至 512 个锁定包')
  // Set iteration visits newly added children once, including cyclic graphs.
  for (const key of required) {
    const entry = fields(packages[key], [
      'resolution',
      'engines',
      'hasBin',
      'deprecated',
    ])
    const { integrity } = fields(entry.resolution, ['integrity'])
    if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))
      throw new Error('每个依赖都需要 SHA-512 完整性记录')
    packages[key] = {
      resolution: { integrity },
    }
    const snapshot = fields(snapshots[key], ['dependencies'])
    for (const [name, version] of Object.entries(map(snapshot.dependencies ?? {})))
      required.add(reference(name, version))
  }
  if (Object.keys(packages).length !== required.size || Object.keys(snapshots).length !== required.size)
    throw new Error('依赖锁中存在未引用的包')
  return {
    manager,
    modules: [...required].sort(),
    manifest: JSON.stringify({ private: true, ...declarations }),
    lock: stringify({
      lockfileVersion: '9.0',
      settings,
      importers: { '.': importer },
      packages,
      snapshots,
    }, { lineWidth: 0 }),
  }
}
