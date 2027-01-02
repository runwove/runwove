import type { Artifact, Project, Run } from './project'
import { createHash, randomUUID } from 'node:crypto'
import { link, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { copySnapshot, currentArtifacts, fileDigest, projectPath } from './artifacts'
import { openProject, projectRun, withProjectLock } from './project'
import { localFile } from './workflow'

type Health = 'ok' | 'missing' | 'invalid'

type Mode = 'verify' | 'locate'

async function check(root: string, path: string, item: Artifact, mode: Mode): Promise<Health> {
  try {
    const source = await localFile(root, path, item.size)
    return mode === 'locate' || await fileDigest(source, item.size) === item.digest
      ? 'ok'
      : 'invalid'
  }
  catch (error) {
    const err = error as NodeJS.ErrnoException
    // Only a missing leaf can be repaired. Never create parents or traverse links.
    return err.code === 'ENOENT' && err.path === join(root, path)
      ? 'missing'
      : 'invalid'
  }
}

export function verifyArtifacts(ctx: Project, items: Artifact[]) {
  return inspect(ctx, items, 'verify')
}

async function inspect(ctx: Project, items: Artifact[], mode: Mode) {
  const issues = []
  const snapshots = new Map<string, Health>()
  for (const item of items) {
    const { id, revision, digest, size } = item
    const path = projectPath(item.path)
    const working = await check(ctx.root, path, item, mode)
    const key = `${digest}:${size}`
    const snapshot = snapshots.get(key) ?? await check(ctx.meta, `objects/${digest}`, item, mode)
    snapshots.set(key, snapshot)
    if (working === 'ok' && snapshot === 'ok')
      continue
    const repair = working === 'ok' && snapshot === 'missing'
      ? 'snapshot' as const
      : working === 'missing' && snapshot === 'ok'
        ? 'working' as const
        : null
    issues.push({
      id,
      revision,
      path,
      working,
      snapshot,
      repair,
    })
  }
  return issues
}

export async function requireIntactArtifacts(ctx: Project, run: Run) {
  const [issue] = await verifyArtifacts(ctx, currentArtifacts(run))
  if (issue) {
    const reason = issue.snapshot === 'ok'
      ? '文件已修改或缺失'
      : '产物快照已损坏或缺失'
    throw new Error(`${issue.id} ${reason}，请用 status --verify 核对`)
  }
}

export async function repairArtifact(project: string, id: string, at: number, options: { runId?: string, allow?: string } = {}) {
  const ctx = await openProject(project)
  async function execute() {
    const run = await projectRun(ctx)
    if (options.runId !== undefined && options.runId !== run.runId)
      throw new Error('运行已更换，请重新查询')
    const item = currentArtifacts(run).find(a => a.id === id && a.revision === at)
    if (!item)
      throw new Error('仅可恢复当前待审或已确认的产物修订')
    // Preview hashes the source. During execution the copy itself checks every byte
    // before the destination can become visible, avoiding a second media read.
    const [issue] = await inspect(ctx, [item], options.allow === undefined
      ? 'verify'
      : 'locate')
    if (!issue?.repair)
      throw new Error('仅在一份文件缺失且另一份完整时可恢复，不覆盖已有文件')
    const plan = {
      root: ctx.root,
      projectId: ctx.projectId,
      runId: run.runId,
      revision: run.revision,
      id,
      artifactRevision: at,
      path: issue.path,
      digest: item.digest,
      size: item.size,
      repair: issue.repair,
    }
    const planId = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
    if (options.allow === undefined)
      return { ...plan, planId, status: 'preview' as const }
    if (options.allow !== planId)
      throw new Error('恢复计划已变化，请重新预览并确认')

    const snapshot = `objects/${item.digest}`
    const restoreFile = issue.repair === 'working'
    const source = restoreFile
      ? await localFile(ctx.meta, snapshot, item.size)
      : await localFile(ctx.root, issue.path, item.size)
    const root = restoreFile ? ctx.root : ctx.meta
    const target = restoreFile ? issue.path : snapshot
    const temp = join(ctx.meta, randomUUID())
    try {
      const copy = await copySnapshot(source, temp, restoreFile ? 0o600 : 0o400)
      if (copy.size !== item.size || copy.digest !== item.digest)
        throw new Error('来源内容已变化，请重新核对')
      if (await check(root, target, item, 'locate') !== 'missing')
        throw new Error('目标路径已变化，请重新核对')
      await link(temp, join(root, target))
      return { ...plan, planId, status: 'repaired' as const }
    }
    finally {
      await rm(temp, { force: true })
    }
  }
  return options.allow === undefined
    ? execute()
    : withProjectLock(ctx, execute)
}
