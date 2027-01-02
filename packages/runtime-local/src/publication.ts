import type { HostManifest } from '@runwove/schema'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { validateManifest } from '@runwove/schema'
import semver from 'semver'
import { packagePath, preflight } from './archive'

const requiredFields = [
  'author',
  'version',
  'title',
  'description',
  'license',
] as const

export function publicationFieldError(field: typeof requiredFields[number], value?: string) {
  if (!value?.trim())
    return `请填写 ${field}`
  if (field === 'author' && !/^[a-z][a-z0-9-]{2,31}$/.test(value))
    return 'author 请填写注册中心账号名，省略 @'
  if (field === 'version' && semver.valid(value) !== value)
    return 'version 请使用规范的版本号，例如 1.0.0'
}

// A local package can be valid without satisfying the registry's publication rules.
export async function inspectPublication(source: string) {
  const fileHashes: string[] = []
  const draft = await preflight(source, undefined, fileHashes)
  const { manifest, report } = draft
  const { findings, files, bytes } = report
  const path = 'runwove.yaml'
  for (const field of requiredFields) {
    const message = publicationFieldError(field, manifest[field])
    if (message) {
      findings.push({
        code: 'metadata',
        path,
        field,
        message,
      })
    }
  }
  for (const file of files) {
    if (file.includes('%') || file.split('/').some(part => ['__proto__', 'constructor', 'prototype'].includes(part)))
      findings.push({ code: 'registry_path', path: file, message: '注册中心不接受该路径，请重命名并更新引用' })
  }
  if (files.length > 128)
    findings.push({ code: 'registry_limit', path, message: '注册中心最多允许 128 个文件' })
  if (bytes > 4 * 1024 * 1024)
    findings.push({ code: 'registry_limit', path, message: '注册中心要求展开后不超过 4 MiB' })
  report.ready = findings.length === 0
  return { ...draft, fileHashes }
}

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
