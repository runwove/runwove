import type { HostManifest } from '@runwove/schema'
import type { inspectPublication } from './archive'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { validateManifest } from '@runwove/schema'
import semver from 'semver'
import { packagePath } from './archive'

export function permissions(manifest: HostManifest) {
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

interface Baseline {
  version: string
  digest: string
  manifest: unknown
  files: string[]
  fileHashes: string[] | null
}

export function comparePublication(draft: Awaited<ReturnType<typeof inspectPublication>>, base: Baseline) {
  const { manifest, report } = draft
  const { files, fileHashes } = base
  const before = validateManifest(base.manifest)
  const invalid = new Error('对照版本与作者、工作流或文件摘要不一致')
  if (before.author !== manifest.author || before.name !== manifest.name || before.version !== base.version
    || !base.version || semver.valid(base.version) !== base.version || semver.prerelease(base.version)
    || !Array.isArray(files) || !files.includes('runwove.yaml') || files.length > 128
    || (fileHashes !== null && (!Array.isArray(fileHashes) || fileHashes.length !== files.length))) {
    throw invalid
  }

  // Legacy releases have no per-file hashes. Never infer equality from the path.
  const previous = new Map<string, string | undefined>()
  const digest = createHash('sha256')
  for (const [index, path] of files.entries()) {
    if (typeof path !== 'string' || path.length > 512 || packagePath(path) !== path || previous.has(path))
      throw invalid
    const hash = fileHashes?.[index]
    if (fileHashes) {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))
        throw invalid
      digest.update(path).update('\0').update(hash, 'hex')
    }
    previous.set(path, hash)
  }
  if (fileHashes && digest.digest('hex') !== base.digest)
    throw invalid

  const old = new Set(permissions(before))
  const requested = new Set(permissions(manifest))
  const keys = new Set([
    ...Object.keys(before),
    ...Object.keys(manifest),
  ] as (keyof HostManifest)[])
  const current = new Set(report.files)
  return {
    permissions: {
      added: [...requested].filter(key => !old.has(key)),
      removed: [...old].filter(key => !requested.has(key)),
    },
    changedSections: [...keys].sort().filter(key => key !== 'version' && key !== 'permissions' && !isDeepStrictEqual(before[key], manifest[key])),
    files: {
      added: report.files.filter(path => !previous.has(path)),
      removed: files.filter(path => !current.has(path)),
      modified: report.files.filter((path, i) => fileHashes && previous.has(path) && previous.get(path) !== draft.fileHashes[i]),
      unknown: report.files.filter(path => !fileHashes && previous.has(path)),
    },
  }
}
