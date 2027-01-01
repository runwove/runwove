import type { Request } from './run'
import type { SpeechExcerpt } from './speech'
import { openProject, projectRun } from './project'
import { bindProvider, previewLocalSpeech, sendLocalSpeech } from './providers'
import { updateRun } from './run'
import { unsettledSpeech } from './speech'

export type ApprovalRequest = Pick<Request, 'revision' | 'requestId'> & (
  | { kind: 'reconcile' }
  | { kind: 'bind', alias: string, connection: string }
  | ({ kind: 'sample' } & SpeechExcerpt)
)

// Freeze the exact operation before opening the browser. Confirmation never
// accepts replacement parameters, paths, text, tools or prices from the client.
export async function openProviderApproval(project: string, request: ApprovalRequest) {
  const ctx = await openProject(project)
  const run = await projectRun(ctx)
  const { projectId, runId, requestId, revision, workflow } = run
  const cursor = {
    projectId,
    runId,
    requestId,
    revision,
  }
  if (request.requestId !== requestId || request.revision !== revision)
    throw new Error('项目进度已变化，请重新读取 status')
  const receipt = await unsettledSpeech(ctx, run)
  const context = {
    project: ctx.title,
    root: ctx.root,
    workflow,
    revision,
  }
  if (request.kind === 'reconcile') {
    if (!receipt || run.status !== 'active')
      throw new Error('未找到当前运行待核对的试音记录')
    // Keep transcript timestamps, credentials and the rest of the project off the page.
    const { planId, receiptId, startedAt, status, output, quote, usage, reviewUsage } = receipt
    const plan = {
      planId,
      startedAt,
      status,
      output,
      quote,
      usage,
      reviewUsage,
    }
    return {
      info: { ...context, kind: 'reconcile' as const, plan },
      async confirm() {
        const state = await updateRun(ctx.root, {
          ...cursor,
          action: { type: 'acknowledge-speech', planId, receiptId },
        })
        if (!state.receipt)
          throw new Error('未找到核对回执')
        return { status: 'acknowledged' as const, revision: state.receipt.revision }
      },
    }
  }

  if (run.status !== 'active' || run.artifacts.some(a => a.status === 'pending') || receipt)
    throw new Error('请先恢复运行、完成审阅并核对试音记录')
  const { alias } = request
  const plan = request.kind === 'bind'
    ? await bindProvider(ctx.root, alias, request.connection)
    : await previewLocalSpeech(ctx.root, {
        alias,
        id: request.id,
        from: request.from,
        line: request.line,
        start: request.start,
        length: request.length,
      })
  if (!('planId' in plan) || plan.projectId !== projectId || plan.runId !== runId || plan.requestId !== requestId || plan.revision !== revision)
    throw new Error('项目进度已变化，请重新读取 status')
  const { planId } = plan

  if ('offer' in plan) {
    const connection = plan.offer.connection!
    return {
      info: { ...context, kind: 'bind' as const, plan },
      async confirm() {
        const state = await bindProvider(ctx.root, alias, connection, planId)
        if (!('bindings' in state) || state.runId !== runId || state.bindings[alias] !== plan.offer.tool || state.toolPins[alias]?.connection !== connection)
          throw new Error('请重新核对项目授权')
        return { status: 'authorized' as const, revision: state.revision }
      },
    }
  }
  const sample = {
    id: plan.id,
    from: plan.from,
    alias,
    text: plan.input.text,
  }
  return {
    info: { ...context, kind: 'sample' as const, plan },
    async confirm() {
      const state = await sendLocalSpeech(ctx.root, cursor, sample, planId)
      if (state.pending?.id !== sample.id || state.pending.path !== plan.output)
        throw new Error('请重新核对试音结果')
      return { status: 'sampled' as const, revision: state.revision }
    },
  }
}
