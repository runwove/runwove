import type { HostManifest } from '@runwove/schema'
import type { Artifact, Project, Run } from './project'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { link, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { localFile, relativePath } from './workflow'

const media: Record<string, [string, string]> = {
  '.md': ['markdown', 'text/markdown'],
  '.txt': ['text', 'text/plain'],
  '.png': ['image', 'image/png'],
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.webp': ['image', 'image/webp'],
  '.wav': ['audio', 'audio/wav'],
  '.mp3': ['audio', 'audio/mpeg'],
  '.mp4': ['video', 'video/mp4'],
  '.webm': ['video', 'video/webm'],
  '.zip': ['archive', 'application/zip'],
}

function matchesHeader(mime: string, header: Buffer) {
  const magic = header.toString('latin1')
  switch (mime) {
    case 'image/png': return magic.startsWith('\x89PNG')
    case 'image/jpeg': return header[0] === 0xFF && header[1] === 0xD8
    case 'image/webp': return magic.startsWith('RIFF') && magic.startsWith('WEBP', 8)
    case 'audio/wav': return magic.startsWith('RIFF') && magic.startsWith('WAVE', 8)
    case 'audio/mpeg': return magic.startsWith('ID3') || (header[0] === 0xFF && (header[1]! & 0xE0) === 0xE0)
    case 'video/mp4': return magic.startsWith('ftyp', 4)
    case 'video/webm': return magic.startsWith('\x1A\x45\xDF\xA3')
    case 'application/zip': return magic.startsWith('PK\x03\x04')
    default: return !mime.startsWith('text/') || !header.includes(0)
  }
}

export function projectPath(path: string) {
  const clean = relativePath(path)
  if (clean.split('/').some(part => part.startsWith('.')) || /\.(?:pem|key|p12|pfx)$/i.test(clean))
    throw new Error('不可登记隐藏文件或密钥')
  return clean
}

export async function currentDigest(ctx: Project, path: string) {
  return fileDigest(await localFile(ctx.root, projectPath(path)))
}

export async function fileDigest(file: string, expectedSize?: number) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(file)) {
    size += chunk.length
    hash.update(chunk)
  }
  if (expectedSize !== undefined && size !== expectedSize)
    throw new Error('产物文件大小不匹配')
  return hash.digest('hex')
}

export async function copySnapshot(source: string, destination: string, mode: number) {
  const hash = createHash('sha256')
  let size = 0
  let first = Buffer.alloc(0)
  await pipeline(createReadStream(source), async function* (stream) {
    for await (const chunk of stream) {
      if (!size)
        first = Buffer.from(chunk.subarray(0, 16))
      hash.update(chunk)
      size += chunk.length
      yield chunk
    }
  }, createWriteStream(destination, { flags: 'wx', mode }))
  return {
    digest: hash.digest('hex'),
    size,
    first,
  }
}

export function currentArtifacts(run: Run) {
  return run.artifacts.filter(item => item.status === 'approved' || item.status === 'pending')
}

export function affectedArtifacts(run: Run, revisions: number[]) {
  const affected: Artifact[] = []
  const stale = new Set(revisions)
  // Every edge points to an older revision. A single forward pass visits all descendants.
  for (const item of currentArtifacts(run)) {
    if (stale.has(item.revision) || item.upstream.some(rev => stale.has(rev))) {
      stale.add(item.revision)
      affected.push(item)
    }
  }
  return affected
}

export function invalidate(run: Run, revisions: number[]) {
  for (const item of affectedArtifacts(run, revisions))
    item.status = 'stale'
}

export async function submit(ctx: Project, run: Run, manifest: HostManifest, id: string, input: string, from?: string[]) {
  const field = manifest.artifacts?.[id]
  if (!field || !Object.hasOwn(manifest.artifacts ?? {}, id) || (field.stage && field.stage !== run.stage))
    throw new Error(`当前阶段未声明产物 ${id}`)
  const path = projectPath(input)
  const source = await localFile(ctx.root, path)
  const [type, mimeType] = media[extname(path).toLowerCase()] ?? ['file', 'application/octet-stream']
  if (field.type !== 'file' && type !== field.type)
    throw new Error('产物类型与声明不匹配')
  const active = currentArtifacts(run)
  const replaced = active.filter(a => a.id === id)
  if (active.some(a => a.id !== id && a.path === path))
    throw new Error('此文件已被其他产物占用')
  invalidate(run, replaced.map(a => a.revision))
  const prior = currentArtifacts(run).filter(a => a.status === 'approved')
  const upstream = from === undefined
    ? prior.map(a => a.revision)
    : from.map((key) => {
        const dependency = prior.find(a => a.id === key)
        if (!dependency)
          throw new Error(`上游产物尚未确认 ${key}`)
        return dependency.revision
      })
  const tmp = join(ctx.meta, 'objects', randomUUID())
  try {
    const { digest, size, first } = await copySnapshot(source, tmp, 0o400)
    if (!size || !matchesHeader(mimeType, first))
      throw new Error('产物为空或文件头不匹配')
    try {
      await link(tmp, join(ctx.meta, 'objects', digest))
    }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST')
        throw err
      if (await fileDigest(await localFile(ctx.meta, `objects/${digest}`)) !== digest)
        throw new Error('历史产物快照已损坏')
    }
    run.artifacts.push({
      id,
      revision: run.revision + 1,
      stage: run.stage,
      path,
      size,
      digest,
      mimeType,
      upstream,
      status: 'pending',
    })
  }
  finally {
    await rm(tmp, { force: true })
  }
}

export async function changedFiles(ctx: Project, artifacts: Artifact[]) {
  const changed: Artifact[] = []
  for (const item of artifacts) {
    if (await currentDigest(ctx, item.path).catch(() => null) !== item.digest)
      changed.push(item)
  }
  return changed
}
