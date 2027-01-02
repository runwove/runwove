import type { RegistrySource } from '@runwove/runtime-local'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { installWorkflow, prepareWorkflow, projectPackage, retainedPackage } from '@runwove/runtime-local'

interface Options {
  source?: string
  registry?: boolean
  allow?: string
}

export async function restore(project: string, options: Options = {}) {
  const target = await projectPackage(project)
  if (target.status === 'ready')
    return target

  async function apply(
    path: string,
    local: Awaited<ReturnType<typeof prepareWorkflow>>,
    remote?: {
      registry: RegistrySource
      release: { id: string, archiveHash: string, size: number }
      confirm: (plan: object, allow?: string) => string
    },
  ) {
    if (local.ref !== target.ref || local.workflow.digest !== target.workflow.digest)
      throw new Error('原包来源、版本或摘要与项目不一致，请核对原安装')
    // Bind approval to this project and checkpoint, never the transient ZIP path.
    const { planId: localId, diagnostics, installed, source, ...details } = local
    const plan = {
      ...details,
      operation: 'restore',
      project: target,
      source: remote
        ? `cloud:${remote.release.id}`
        : source,
      release: remote?.release,
      network: !!remote,
    }
    const planId = remote
      ? remote.confirm(plan, options.allow)
      : createHash('sha256').update(JSON.stringify(plan)).digest('hex')
    if (options.allow === undefined) {
      return {
        ...plan,
        status: 'preview' as const,
        planId,
        diagnostics,
        installed,
      }
    }
    if (options.allow !== planId || !isDeepStrictEqual(target, await projectPackage(project)))
      throw new Error('恢复计划或项目进度已变化，请重新预览')
    const installation = await installWorkflow(path, localId, remote?.registry)
    return {
      status: 'restored' as const,
      project: { ...target, status: 'ready' as const },
      installation,
    }
  }

  if (options.registry) {
    const { withSubscription } = await import('./registry')
    return withSubscription(target.workflow, ({ path, local, registry }, release, confirm) =>
      apply(path, local, { registry, release, confirm }))
  }
  const path = options.source ?? await retainedPackage(target.workflow)
  if (!path) {
    if (options.allow !== undefined)
      throw new Error('本机没有匹配的保留包，请重新预览')
    return {
      ...target,
      hint: target.workflow.registry
        ? '本机缺少原包。核对原服务和当前账号后，可用 --registry 从订阅预览恢复。'
        : '本机缺少原包。请用 --source 指定原目录或 ZIP。',
    }
  }
  return apply(path, await prepareWorkflow(path))
}
