import type { ToolAccess } from './capabilities'
import type { Bundle } from './delivery'
import type { Options } from './doctor'
import type { Project, Run, ToolPin } from './project'
import type { Installation } from './registry'
import type { SpeechSample } from './speech'
import type { Workflow } from './workflow'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { currentArtifacts, currentDigest, invalidate, submit } from './artifacts'
import { pinTool, projectCapability, sameBinding } from './capabilities'
import { bundle, planArchive } from './delivery'
import { trackProject } from './discovery'
import { diagnose, resolveValues } from './doctor'
import { installationRef } from './origin'
import { providerAccess, speechRequirements } from './profile'
import { mutate, openProject, projectRun } from './project'
import { openInstalled } from './registry'
import { requireIntactArtifacts, verifyArtifacts } from './repair'
import { synthesizeSample, unsettledSpeech } from './speech'
import { localFile, maxSkillBytes } from './workflow'

export type Action =
  | { type: 'submit', id: string, path: string, from?: string[] }
  | { type: 'acknowledge-speech', planId: string, receiptId?: string }
  | ({ type: 'speech', allow: string } & SpeechSample)
  | ({ type: 'bundle', allow: string } & Bundle)
  | { type: 'approve' }
  | { type: 'reject', feedback: string }
  | { type: 'bind', alias: string, offer: ToolPin }
  | { type: 'configure', options: Options }
  | { type: 'stage', stage: string }
  | { type: 'cancel' | 'pause' | 'resume' | 'finish' }

export interface Request {
  projectId?: string
  runId?: string
  review?: { id: string, revision: number }
  revision: number
  requestId: string
  action: Action
}

function ended(run: Run) {
  return run.status === 'cancelled' || run.status === 'completed'
}

export function assignments(workflow: Workflow, options: Options) {
  const stage = options.stage ?? workflow.stages.keys().next().value
  if (!stage || !workflow.stages.has(stage))
    throw new Error('请选择工作流定义中的阶段')
  return {
    stage,
    inputs: resolveValues(workflow.manifest.inputs, options.inputs),
    config: resolveValues(workflow.manifest.config, options.config),
  }
}

async function describe(ctx: Project, run: Run, workflow: Workflow, verify: boolean, access?: ToolAccess) {
  access ??= await providerAccess(ctx, run, workflow)
  const pending = run.artifacts.find(a => a.status === 'pending')
  const report = await diagnose(workflow, run, { run, access })
  const speech = speechRequirements(workflow, run)
    .map(([alias, req]) => ({
      alias,
      stage: req.stage,
      outputs: Object.entries(workflow.manifest.artifacts ?? {})
        .filter(([, item]) => item.type === 'audio' && (!item.stage || item.stage === run.stage))
        .map(([id, item]) => ({ id, title: item.title })),
    }))
  const artifactIssues = verify
    ? await verifyArtifacts(ctx, currentArtifacts(run))
    : []
  const unresolved = await unsettledSpeech(ctx, run)
  const status = run.status !== 'active'
    ? run.status
    : unresolved || pending || !report.ready || artifactIssues.length
      ? 'waiting_user'
      : 'waiting_host'
  return {
    projectId: ctx.projectId,
    runId: run.runId,
    workflow: run.workflow,
    workflowRef: installationRef(run.workflow),
    requestId: run.requestId,
    revision: run.revision,
    stageId: run.stage,
    views: [...workflow.views].filter(([, view]) => run.status === 'active' && view.stage === run.stage
      && (!pending || view.components.every(item => item.type === 'preview'))).map(([id, view]) => ({ id, title: view.title })),
    status,
    inputs: run.inputs,
    config: run.config,
    findings: report.findings,
    environment: report.environment,
    bindings: report.bindings,
    speech,
    toolPins: run.toolPins ?? {},
    candidates: report.candidates,
    modified: artifactIssues.filter(item => item.working !== 'ok').map(item => item.id),
    artifactIssues,
    pending,
    unresolved,
    feedback: run.feedback,
    artifacts: run.artifacts,
    task: status === 'waiting_host'
      ? {
          instructions: workflow.stages.get(run.stage),
          stages: [
            ...workflow.stages.keys(),
          ],
          skills: Object.keys(workflow.manifest.skills ?? {}),
          expectedArtifacts: Object.keys(workflow.manifest.artifacts ?? {}).filter((id) => {
            const stage = workflow.manifest.artifacts?.[id]?.stage
            return !stage || stage === run.stage
          }),
        }
      : undefined,
  }
}

export async function startRun(project: string, workflow: Installation, options: Options = {}, access?: ToolAccess) {
  return startVerifiedRun(project, await openInstalled(workflow), options, access)
}

// Only called with an immutable package verified by openInstalled in the same operation.
export async function startVerifiedRun(project: string, loaded: Workflow & { installation: Installation }, options: Options, access?: ToolAccess) {
  const workflow = loaded.installation
  const ctx = await openProject(project)
  const run = await mutate(ctx, async (previous) => {
    if (previous && !ended(previous))
      throw new Error('项目已有未结束的运行，请先恢复或取消')
    if (previous && (previous.workflow.digest !== workflow.digest || installationRef(previous.workflow) !== installationRef(workflow)))
      throw new Error('工作流版本与项目绑定不一致')
    return {
      schemaVersion: 1,
      projectId: ctx.projectId,
      runId: randomUUID(),
      workflow,
      requestId: randomUUID(),
      revision: 1,
      status: 'active',
      toolPins: previous?.toolPins,
      ...assignments(loaded, {
        ...options,
        config: {
          ...previous?.config,
          ...options.config,
        },
      }),
      artifacts: [],
      receipts: [],
    }
  })
  return {
    ...await describe(ctx, run, loaded, false, access),
    ...await trackProject(ctx, workflow.digest),
  }
}

export async function status(project: string, verify = false, access?: ToolAccess) {
  const ctx = await openProject(project)
  const run = await projectRun(ctx)
  return describe(ctx, run, await openInstalled(run.workflow), verify, access)
}

export async function readSkill(project: string, name: string) {
  const ctx = await openProject(project)
  const run = await projectRun(ctx)
  const workflow = await openInstalled(run.workflow)
  const path = workflow.manifest.skills?.[name]
  if (!path || !Object.hasOwn(workflow.manifest.skills ?? {}, name))
    throw new Error('工作流未声明此技能')
  return readFile(await localFile(workflow.root, path, maxSkillBytes), 'utf8')
}

export async function previewBundle(project: string, options: Bundle) {
  const ctx = await openProject(project)
  const run = await projectRun(ctx)
  return planArchive(run, await openInstalled(run.workflow), options)
}

async function apply(ctx: Project, run: Run, workflow: Workflow, action: Action, access?: ToolAccess) {
  if (ended(run))
    throw new Error('运行已结束')
  if (action.type === 'cancel') {
    run.status = 'cancelled'
    return
  }
  const unresolved = await unsettledSpeech(ctx, run)
  if (action.type === 'acknowledge-speech') {
    if (!unresolved || unresolved.planId !== action.planId
      || (action.receiptId !== undefined && unresolved.receiptId !== action.receiptId)) {
      throw new Error('未找到匹配的待核对试音记录')
    }
    return
  }
  if (unresolved)
    throw new Error('已有试音请求，请先核对服务回执，禁止自动重试')
  if (action.type === 'resume') {
    run.status = 'active'
    return
  }
  if (run.status === 'paused')
    throw new Error('请先恢复运行')
  if (action.type === 'pause') {
    run.status = 'paused'
    return
  }

  const pending = run.artifacts.find(a => a.status === 'pending')
  if (action.type === 'reject' || action.type === 'approve') {
    if (!pending)
      throw new Error('没有待审产物')
    if (action.type === 'reject') {
      pending.status = 'rejected'
      pending.feedback = action.feedback
      return
    }
    await requireIntactArtifacts(ctx, run)
    pending.status = 'approved'
    return
  }
  if (pending)
    throw new Error('请先审阅当前产物')
  if (action.type === 'stage') {
    if (!workflow.stages.has(action.stage))
      throw new Error('未知阶段')
    run.stage = action.stage
    return
  }
  if (action.type === 'bind') {
    const { alias, offer } = action
    const { manifest } = workflow
    const check = projectCapability(manifest, alias, run, access, offer)
    if (!check.tool)
      throw new Error(check.reason)
    const requirement = manifest.requires!.capabilities![alias]!
    if (Object.entries(requirement.requiredWhen ?? {}).some(([key, value]) => run.config[key] !== value))
      throw new Error('当前配置未启用此能力')
    const match = check.candidates.find(candidate => sameBinding(candidate, offer))
    if (!match || match.tool.startsWith('builtin:'))
      throw new Error('不可替换内置工具')
    const previous = run.toolPins?.[alias]
    if (!previous || !sameBinding(previous, match)) {
      const affected = currentArtifacts(run).filter(item => !requirement.stage || requirement.stage === item.stage)
      invalidate(run, affected.map(item => item.revision))
      run.toolPins = {
        ...run.toolPins,
        [alias]: pinTool(match),
      }
    }
    return
  }
  if (action.type === 'configure') {
    const { inputs, config } = action.options
    const next = assignments(workflow, {
      stage: run.stage,
      inputs: {
        ...run.inputs,
        ...inputs,
      },
      config: {
        ...run.config,
        ...config,
      },
    })
    if (currentArtifacts(run).length && inputs && Object.keys(inputs).length)
      throw new Error('已有已审产物，请通过修订产物更新内容')
    const affected = new Set<string>()
    const { manifest } = workflow
    for (const key of Object.keys(config ?? {})) {
      if (JSON.stringify(run.config[key]) === JSON.stringify(next.config[key]))
        continue
      const stage = manifest.config?.[key]?.stage
      if (stage)
        affected.add(stage)
      else
        affected.add('*')
    }
    const outdated = currentArtifacts(run).filter(item => affected.has('*') || affected.has(item.stage))
    invalidate(run, outdated.map(item => item.revision))
    Object.assign(run, next)
    return
  }
  if (action.type === 'speech')
    return synthesizeSample(ctx, run, workflow, action, access)
  access ??= await providerAccess(ctx, run, workflow)
  const report = await diagnose(workflow, run, { run, access })
  if (!report.ready)
    throw new Error('当前阶段有阻塞项，请查看 status')
  if (action.type === 'bundle')
    return bundle(ctx, run, workflow, action)
  if (action.type === 'submit') {
    await submit(ctx, run, workflow.manifest, action.id, action.path, action.from)
    return
  }
  if (action.type !== 'finish')
    throw new Error('未知操作')
  const active = currentArtifacts(run)
  const { artifacts, outputs } = workflow.manifest
  const required = new Set(Object.values(outputs ?? {}).map(output => output.artifact))
  for (const [id, field] of Object.entries(artifacts ?? {})) {
    if (field.required !== false)
      required.add(id)
  }
  for (const id of required) {
    if (!active.some(a => a.id === id && a.status === 'approved'))
      throw new Error(`缺少已确认的产物 ${id}`)
  }
  const missing = report.findings.find(item => item.severity === 'later')
  if (missing)
    throw new Error(`阶段 ${missing.stage} 仍有缺项 ${missing.field}`)
  await requireIntactArtifacts(ctx, run)
  run.status = 'completed'
}

export async function updateRun(project: string, request: Request, access?: ToolAccess) {
  const ctx = await openProject(project)
  const { requestId, revision, action } = request
  let loaded: Workflow | undefined
  let receipt: Run['receipts'][number] | undefined
  const run = await mutate(ctx, async (previous) => {
    if (!previous)
      throw new Error('项目尚未开始运行')
    if ((request.projectId !== undefined && previous.projectId !== request.projectId)
      || (request.runId !== undefined && previous.runId !== request.runId)) {
      throw new Error('项目或运行已更换，请重新查询')
    }
    const prior = previous.receipts.find(r => r.requestId === requestId)
    if (request.review && !prior) {
      const { id, revision: target } = request.review
      const match = previous.artifacts.find(item => item.id === id && item.revision === target)
      if (match?.status !== 'pending')
        throw new Error('待审产物与指定修订不匹配')
    }
    const fingerprint = (digest?: string) => {
      const fields: unknown[] = [revision, action, digest]
      if (request.review)
        fields.push(request.review.id, request.review.revision)
      return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
    }
    if (prior) {
      const digest = action.type === 'submit'
        ? await currentDigest(ctx, action.path)
        : undefined
      if (prior.fingerprint !== fingerprint(digest))
        throw new Error('请求已处理，拒绝不同内容')
      receipt = prior
      return previous
    }
    if (previous.revision !== revision || previous.requestId !== requestId)
      throw new Error('修订已过期，请重新读取 status')
    loaded = await openInstalled(previous.workflow)
    await apply(ctx, previous, loaded, action, access)
    previous.revision++
    previous.requestId = randomUUID()
    const digest = action.type === 'submit'
      ? previous.artifacts.at(-1)?.digest
      : undefined
    receipt = {
      requestId,
      revision: previous.revision,
      fingerprint: fingerprint(digest),
    }
    previous.receipts.push(receipt)
    return previous
  })
  return {
    ...await describe(ctx, run, loaded ?? await openInstalled(run.workflow), action.type === 'resume', access),
    receipt,
  }
}
