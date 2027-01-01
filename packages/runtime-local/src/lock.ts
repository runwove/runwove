import { readFile } from 'node:fs/promises'
import { isMap, isScalar, parseAllDocuments } from 'yaml'
import { localFile } from './workflow'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Inspect the root importer only. Preparing or trusting dependencies is a separate step.
export async function checkLock(root: string, paths: { manifest: string, lockfile: string }, manager?: string) {
  try {
    const metadata = await localFile(root, paths.manifest, 256 * 1024)
    const pkg: unknown = JSON.parse(await readFile(metadata, 'utf8'))
    if (!record(pkg))
      return '依赖清单格式无效'
    if (manager && pkg.packageManager !== undefined && pkg.packageManager !== manager)
      return '依赖清单的包管理器版本与工作流不一致'
    const file = await localFile(root, paths.lockfile, 4 * 1024 * 1024)
    const docs = parseAllDocuments(await readFile(file, 'utf8'), { prettyErrors: false, stringKeys: true })
    if (!docs.length || docs.length > 2 || docs.some(doc => doc.errors.length || doc.warnings.length || doc.get('lockfileVersion') !== '9.0'))
      return '需要有效的 pnpm v9 格式锁文件'
    // pnpm may prepend a separate package manager lock document.
    if (docs.length === 2) {
      const pinned = docs[0]!.getIn([
        'importers',
        '.',
        'packageManagerDependencies',
        'pnpm',
        'version',
      ])
      if (typeof pinned !== 'string' || (manager && `pnpm@${pinned}` !== manager))
        return '锁文件的包管理器版本与工作流不一致'
    }
    const importer = docs.at(-1)!.getIn(['importers', '.'])
    if (!isMap(importer))
      return '锁文件缺少根项目'
    for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const declared = pkg[group] ?? {}
      const locked = importer.get(group)
      if (!record(declared) || (locked !== undefined && !isMap(locked)))
        return `${group} 格式无效`
      const entries = isMap(locked)
        ? locked.items
        : []
      if (Object.keys(declared).length !== entries.length)
        return `${group} 清单和锁文件不一致`
      for (const { key, value } of entries) {
        if (!isScalar(key) || typeof key.value !== 'string' || !Object.hasOwn(declared, key.value)
          || typeof declared[key.value] !== 'string' || !isMap(value)
          || value.get('specifier') !== declared[key.value] || typeof value.get('version') !== 'string') {
          return `${group} 清单和锁文件不一致`
        }
      }
    }
  }
  catch {
    return '无法安全读取依赖清单或锁文件'
  }
}
