import { createHash, randomUUID } from 'node:crypto'
import { link, readFile, rm } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { affectedArtifacts, copySnapshot, currentArtifacts, fileDigest, projectPath } from './artifacts'
import { openProject, projectRun } from './project'
import { localFile } from './workflow'

export async function listArtifacts(project: string, runId?: string) {
  const run = await projectRun(await openProject(project), runId)
  return {
    projectId: run.projectId,
    runId: run.runId,
    revision: run.revision,
    status: run.status,
    artifacts: run.artifacts,
  }
}

export async function artifactImpact(project: string, id: string) {
  const run = await projectRun(await openProject(project))
  const selected = currentArtifacts(run).find(a => a.id === id && a.status === 'approved')
  if (!selected)
    throw new Error('请指定当前已确认的产物')
  const affected = affectedArtifacts(run, [selected.revision])
  const byRevision = new Map(affected.map(a => [a.revision, a.id]))
  return {
    projectId: run.projectId,
    runId: run.runId,
    revision: run.revision,
    affected: affected.map(item => ({
      id: item.id,
      revision: item.revision,
      stage: item.stage,
      via: item.upstream.filter(rev => byRevision.has(rev)).map(rev => byRevision.get(rev)!),
    })),
  }
}

async function lookup(project: string, id: string, at: number, runId?: string) {
  if (!Number.isSafeInteger(at) || at < 1)
    throw new Error('请用 --at 指定产物修订号')
  const ctx = await openProject(project)
  const run = await projectRun(ctx, runId)
  const item = run.artifacts.find(a => a.id === id && a.revision === at)
  if (!item)
    throw new Error('未找到指定产物修订')
  const info = { projectId: ctx.projectId, runId: run.runId, artifact: item }
  const source = await localFile(ctx.meta, `objects/${item.digest}`, item.size)
  return { ctx, run, item, info, source }
}

export async function artifactSource(project: string, id: string, at: number, runId: string) {
  const { item, info, source } = await lookup(project, id, at, runId)
  if (await fileDigest(source) !== item.digest)
    throw new Error('产物快照已损坏')
  return { ...info, source }
}

export async function showArtifact(project: string, id: string, at: number, options: { runId?: string, output?: string } = {}) {
  const { ctx, run, item, info, source } = await lookup(project, id, at, options.runId)
  if (options.output === undefined) {
    if (!item.mimeType.startsWith('text/') || item.size > 256 * 1024)
      throw new Error('请用 --output 指定项目内的新文件名')
    const data = await readFile(source)
    if (data.length !== item.size || createHash('sha256').update(data).digest('hex') !== item.digest)
      throw new Error('产物快照已损坏')
    return {
      ...info,
      content: data.toString('utf8'),
    }
  }

  const name = projectPath(options.output)
  if (name.includes('/') || extname(name) !== extname(item.path))
    throw new Error('请使用同扩展名的项目根目录文件名')
  const current = options.runId === undefined
    ? run
    : await projectRun(ctx)
  if (currentArtifacts(current).some(a => a.path === name))
    throw new Error('不能写入当前产物路径')
  const output = join(ctx.root, name)
  const temp = join(ctx.meta, randomUUID())
  try {
    const { size, digest } = await copySnapshot(source, temp, 0o600)
    if (size !== item.size || digest !== item.digest)
      throw new Error('产物快照已损坏')
    // Publish a verified copy without overwriting a working file or linking the object itself.
    await link(temp, output)
    return { ...info, output }
  }
  finally {
    await rm(temp, { force: true })
  }
}
