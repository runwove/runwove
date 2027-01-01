import type { Request } from './run'
import type { SpeechExcerpt, SpeechSample } from './speech'
import { pinTool, resolveCapability, sameBinding } from './capabilities'
import { endpoint, minimaxOffer, minimaxSpeech } from './minimax'
import { change, connections, granted, grantFor, hash, providerAccess, readKey, scope } from './profile'
import { openProject, projectRun } from './project'
import { openInstalled } from './registry'
import { status, updateRun } from './run'
import { previewSpeech } from './speech'

export async function bindProvider(path: string, alias: string, id: string, allow?: string) {
  const ctx = await openProject(path)
  const run = await projectRun(ctx)
  const { manifest } = await openInstalled(run.workflow)
  const offer = minimaxOffer(id)
  const requirement = manifest.requires?.capabilities?.[alias]
  if (!requirement || !resolveCapability(manifest, alias, [offer]).candidates.length
    || Object.entries(requirement.requiredWhen ?? {}).some(([k, v]) => run.config[k] !== v)) {
    throw new Error('当前工作流没有启用兼容的 MiniMax 配音能力')
  }
  const record = (await connections()).find(item => item.id === id)
  if (!record)
    throw new Error('连接不存在')
  await readKey(record)
  const { projectId, runId, requestId, revision } = run
  const cursor = {
    projectId,
    runId,
    requestId,
    revision,
  }
  const grant = scope(ctx, run, alias)
  const plan = {
    ...cursor,
    workflow: run.workflow,
    project: ctx.title,
    alias,
    offer: pinTool(offer),
    destination: endpoint,
    previous: run.toolPins?.[alias],
  }
  const planId = hash([plan, grant])
  if (allow === undefined)
    return { ...plan, planId }
  if (allow !== planId)
    throw new Error('授权计划已变化，请刷新后重新确认')
  await change(async (items) => {
    const selected = items.find(item => item.id === id)
    if (!selected)
      throw new Error('原连接已移除')
    await readKey(selected)
    // Commit the project pin first. Interrupted changes cannot grant new access.
    await updateRun(ctx.root, {
      ...cursor,
      action: { type: 'bind', alias, offer: plan.offer },
    }, {
      offers: [offer],
      isAuthorized: (scope, key, pin) => scope.projectId === projectId && scope.workflow.digest === run.workflow.digest
        && key === alias && sameBinding(offer, pin),
    })
    for (const item of items)
      delete item.grants[grant]
    selected.grants[grant] = grantFor(selected)
  })
  return status(ctx.root, true)
}

export async function revokeProvider(path: string, alias: string, id: string) {
  const ctx = await openProject(path)
  const run = await projectRun(ctx)
  await change(async (items) => {
    const record = items.find(item => item.id === id)
    if (!record || !granted(ctx, run, alias, record))
      throw new Error('授权已变化，请刷新项目')
    delete record.grants[scope(ctx, run, alias)]
  })
  return status(ctx.root, true)
}

async function sampleAccess(path: string, alias: string) {
  const ctx = await openProject(path)
  const run = await projectRun(ctx)
  const access = await providerAccess(ctx, run, await openInstalled(run.workflow))
  const pin = run.toolPins?.[alias]
  if (!access || !pin || !access.isAuthorized(run, alias, pin))
    throw new Error('请先授权当前项目使用 MiniMax 连接')
  access.speech = minimaxSpeech(async () => {
    const current = (await connections()).find(item => granted(ctx, run, alias, item))
    if (!current)
      throw new Error('服务授权已撤销')
    return readKey(current)
  })
  return access
}

export async function previewLocalSpeech(path: string, sample: SpeechSample | SpeechExcerpt) {
  return previewSpeech(path, sample, await sampleAccess(path, sample.alias))
}

export async function sendLocalSpeech(path: string, cursor: Omit<Request, 'action' | 'review'>, sample: SpeechSample, allow: string) {
  const access = await sampleAccess(path, sample.alias)
  return updateRun(path, {
    ...cursor,
    action: { ...sample, type: 'speech', allow },
  }, access)
}
