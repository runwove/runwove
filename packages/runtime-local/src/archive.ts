import type { Readable } from 'node:stream'
import type { PackageFinding } from './preflight'
import type { Workflow } from './workflow'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual } from 'node:util'
import { crc32 } from 'node:zlib'
import { openPromise } from 'yauzl'
import { ZipFile } from 'yazl'
import { dependencyInputs } from './lock'
import { inspectFile } from './preflight'
import { fileInfo, loadWorkflow, localFile, relativePath } from './workflow'

const limits = { files: 1024, bytes: 128 * 1024 * 1024, archive: 64 * 1024 * 1024 }

export function packagePath(raw: string) {
  const path = relativePath(raw)
  const parts = path.split('/')
  if (parts.length > 24 || path.length > 512
    || parts.some(part => /^(?:\.|node_modules$|(?:nul|con|prn|aux|com\d|lpt\d)(?:\.|$))/i.test(part))
    || /\.(?:zip|7z|rar|tgz|gz|tar|pem|key|p12|pfx)$/i.test(path)) {
    throw new Error(`不允许的包路径 ${path}`)
  }
  return path
}

// Only include explicitly declared files. Never walk the user's working tree.
export async function packageFiles({ root, manifest: m }: Workflow) {
  if (await fileInfo(join(root, '.runwove', 'project.yaml')))
    throw new Error('项目目录不能作为工作流包，请使用独立的工作流源目录')
  const packages = m.dependencies?.packages
  const paths = new Set([
    'runwove.yaml',
    m.entry,
    ...Object.values(m.views ?? {}),
    ...Object.values(m.skills ?? {}),
    ...Object.values(m.resources ?? {}),
    ...Object.values(m.tools ?? {}).map(tool => tool.entry),
    ...packages
      ? [packages.manifest, packages.lockfile]
      : [],
  ].map(packagePath))
  for (const path of ['README.md', 'LICENSE', 'workflow.lock']) {
    if (await fileInfo(join(root, path)))
      paths.add(path)
  }
  const unique = new Set([...paths].map(path => path.normalize().toLowerCase()))
  if (unique.size !== paths.size || paths.size > limits.files)
    throw new Error('包内路径冲突或文件过多')
  return [...paths].sort()
}

export async function extractZip(source: string, root: string) {
  if ((await stat(source)).size > limits.archive)
    throw new Error('ZIP 超过 64 MiB')
  const zip = await openPromise(source, { strictFileNames: true, autoClose: false })
  const seen = new Set<string>()
  let bytes = 0
  try {
    if (zip.entryCount > limits.files)
      throw new Error('ZIP 条目过多')
    for await (const entry of zip.eachEntry()) {
      const folder = entry.fileName.endsWith('/')
      const path = packagePath(folder
        ? entry.fileName.slice(0, -1)
        : entry.fileName)
      const key = path.normalize().toLowerCase()
      if (seen.has(key))
        throw new Error(`ZIP 路径重复 ${path}`)
      seen.add(key)
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      if (entry.isEncrypted() || (type && type !== (folder ? 0o040000 : 0o100000)))
        throw new Error(`不允许加密、链接或特殊文件 ${path}`)
      if (folder) {
        if (entry.uncompressedSize)
          throw new Error('ZIP 目录包含数据')
        continue
      }
      if (bytes + entry.uncompressedSize > limits.bytes)
        throw new Error('ZIP 展开体积超限')
      const output = join(root, path)
      await mkdir(dirname(output), { recursive: true })
      let checksum = 0
      await pipeline(await zip.openReadStreamPromise(entry), async function* (input: Readable) {
        for await (const chunk of input) {
          bytes += chunk.length
          if (bytes > limits.bytes)
            throw new Error('ZIP 展开体积超限')
          checksum = crc32(chunk, checksum)
          yield chunk
        }
      }, createWriteStream(output, { flags: 'wx', mode: 0o600 }))
      if (checksum !== entry.crc32)
        throw new Error(`ZIP 校验失败 ${path}`)
    }
  }
  finally {
    zip.close()
  }
}

// Hash normalized paths and file contents, independent of archive order and timestamps.
export async function snapshot(workflow: Workflow, destination?: string, findings?: PackageFinding[], hashes?: string[]) {
  const files = await packageFiles(workflow)
  const skills = findings && new Set(Object.values(workflow.manifest.skills ?? {}).map(relativePath))
  const digest = createHash('sha256')
  let bytes = 0
  for (const path of files) {
    const source = await localFile(workflow.root, path, limits.bytes - bytes)
    const hash = createHash('sha256')
    const inspection = findings && inspectFile(path, !!skills?.has(path), findings)
    const stream = createReadStream(source)
    async function* chunks() {
      for await (const chunk of stream) {
        bytes += chunk.length
        if (bytes > limits.bytes)
          throw new Error('包体积超限')
        inspection?.write(chunk)
        hash.update(chunk)
        yield chunk
      }
    }
    if (destination) {
      const target = join(destination, path)
      await mkdir(dirname(target), { recursive: true })
      await pipeline(chunks(), createWriteStream(target, { flags: 'wx', mode: 0o400 }))
    }
    else {
      for await (const _ of chunks()) { /* Hash without buffering files. */ }
    }
    inspection?.end()
    const bytesHash = hash.digest()
    hashes?.push(bytesHash.toString('hex'))
    digest.update(path).update('\0').update(bytesHash)
  }
  return {
    files,
    bytes,
    digest: digest.digest('hex'),
  }
}

export async function writeZip(archive: string, files: { path: string, source: string }[]) {
  const zip = new ZipFile()
  const writer = createWriteStream(archive, { flags: 'wx', mode: 0o600 })
  zip.on('error', err => writer.destroy(err))
  // Keep temporary file timestamps and permissions out of the distributed archive.
  const metadata = {
    mtime: new Date(2000, 0, 1),
    forceDosTimestamp: true,
    mode: 0o100644,
  }
  for (const file of files)
    zip.addFile(file.source, file.path, metadata)
  const finished = pipeline(zip.outputStream, writer)
  zip.end()
  await finished
}

async function preflight(source: string, bundle?: string, hashes?: string[]) {
  const workflow = await loadWorkflow(source)
  const findings: PackageFinding[] = []
  const summary = await snapshot(workflow, bundle, findings, hashes)
  const checked = bundle
    ? await loadWorkflow(bundle)
    : workflow
  if (!isDeepStrictEqual(checked.manifest, workflow.manifest))
    throw new Error('清单已变化，请重新检查')
  const packages = checked.manifest.dependencies?.packages
  let locked
  if (packages) {
    try {
      const { manager, modules } = await dependencyInputs(checked)
      locked = { ...packages, manager, modules }
    }
    catch {
      findings.push({
        code: 'dependencies',
        path: relativePath(packages.lockfile),
        message: '依赖清单或锁文件无法用于准备环境，请核对版本、来源与完整性记录',
      })
    }
  }
  return {
    report: { ...summary, ready: !findings.length, findings },
    manifest: checked.manifest,
    locked,
  }
}

export async function checkPackage(source: string) {
  return (await preflight(source)).report
}

export async function inspectPublication(source: string) {
  const fileHashes: string[] = []
  const result = await preflight(source, undefined, fileHashes)
  return { ...result, fileHashes }
}

export async function packWorkflow(source: string, output: string, expectedDigest?: string) {
  const path = resolve(output)
  const temp = await mkdtemp(join(dirname(path), '.runwove-'))
  try {
    const bundle = join(temp, 'files')
    const { ready, findings, ...summary } = (await preflight(source, bundle)).report
    if (!ready) {
      throw new Error(findings.map(f => `${f.path}${f.line
        ? `:${f.line}`
        : ''} · ${f.message}`).join('\n'))
    }
    if (expectedDigest !== undefined && expectedDigest !== summary.digest)
      throw new Error('包内容与预览不一致，请重新运行 pack --check')
    const archive = join(temp, 'workflow.zip')
    await writeZip(archive, summary.files.map(path => ({
      path,
      source: join(bundle, path),
    })))
    if ((await stat(archive)).size > limits.archive)
      throw new Error('ZIP 超过 64 MiB')
    if (await fileInfo(path))
      throw new Error('输出路径已存在')
    await link(archive, path)
    return { path, ...summary }
  }
  finally {
    await rm(temp, { recursive: true, force: true })
  }
}
