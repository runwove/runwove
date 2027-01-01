import type { Project, Run } from './project'
import type { Workflow } from './workflow'
import { createHash, randomUUID } from 'node:crypto'
import { link, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { packagePath, writeZip } from './archive'
import { changedFiles, currentArtifacts, fileDigest, submit } from './artifacts'
import { archiveCapability, resolveCapability } from './capabilities'
import { localFile } from './workflow'

export interface Bundle {
  id: string
  from: string[]
}

export function planArchive(run: Run, { manifest }: Workflow, { id, from }: Bundle) {
  if (run.status !== 'active' || run.artifacts.some(a => a.status === 'pending'))
    throw new Error('请先恢复运行并完成当前审阅')
  const requirements = Object.entries(manifest.requires?.capabilities ?? {})
  const match = requirements.find(([alias, cap]) => (cap.capability ?? alias) === archiveCapability && (!cap.stage || cap.stage === run.stage))
  if (!match)
    throw new Error('当前阶段未声明 archive.create')
  const [alias, cap] = match
  const binding = resolveCapability(manifest, alias)
  if (!binding.tool || Object.entries(cap.requiredWhen ?? {}).some(([key, value]) => run.config[key] !== value))
    throw new Error(binding.reason ?? '当前配置未启用打包')
  const output = manifest.artifacts?.[id]
  if (output?.type !== 'archive' || (output.stage && output.stage !== run.stage))
    throw new Error('请指定本阶段声明的 archive 产物')
  if (!from.length || from.length > 1024)
    throw new Error('请用 --from 指定 1 至 1024 项已确认产物')
  const approved = new Map(currentArtifacts(run).map(a => [a.id, a]))
  const seen = new Set<string>()
  const files = from.map((key) => {
    const item = approved.get(key)
    if (!item || item.status !== 'approved' || item.mimeType === 'application/zip')
      throw new Error(`不可打包的产物 ${key}`)
    const path = packagePath(item.path)
    const normalized = path.normalize().toLowerCase()
    if (seen.has(normalized))
      throw new Error('归档内存在同名文件')
    seen.add(normalized)
    return {
      id: key,
      path,
      digest: item.digest,
      revision: item.revision,
      size: item.size,
    }
  })
  const plan = {
    projectId: run.projectId,
    runId: run.runId,
    revision: run.revision,
    requestId: run.requestId,
    packageDigest: run.workflow.digest,
    tool: binding.tool,
    version: binding.version,
    id,
    output: `${id}-${run.requestId}.zip`,
    files,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
  }
  return {
    ...plan,
    planId: createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
  }
}

export async function bundle(ctx: Project, run: Run, workflow: Workflow, action: Bundle & { allow: string }) {
  const plan = planArchive(run, workflow, action)
  if (plan.planId !== action.allow)
    throw new Error('打包计划不匹配，请重新预览并确认')
  const selected = new Set(action.from)
  if ((await changedFiles(ctx, currentArtifacts(run).filter(a => selected.has(a.id)))).length)
    throw new Error('文件已修改，请重新登记并审阅')
  const files = []
  for (const file of plan.files) {
    const source = await localFile(ctx.meta, `objects/${file.digest}`)
    if (await fileDigest(source) !== file.digest)
      throw new Error('产物快照已损坏')
    files.push({ path: file.path, source })
  }
  const temp = join(ctx.meta, randomUUID())
  const destination = join(ctx.root, plan.output)
  try {
    await writeZip(temp, files)
    await link(temp, destination)
    try {
      await submit(ctx, run, workflow.manifest, action.id, plan.output, action.from)
    }
    catch (error) {
      await rm(destination, { force: true })
      throw error
    }
  }
  finally {
    await rm(temp, { force: true })
  }
}
