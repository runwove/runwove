import type { ToolAccess } from './capabilities'
import type { Project, Run, ToolPin } from './project'
import type { Workflow } from './workflow'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Type as T } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { changedFiles, currentArtifacts, submit } from './artifacts'
import { diagnose } from './doctor'
import { atomicWrite, openProject, projectRun } from './project'
import { openInstalled } from './registry'
import { fileInfo, localFile } from './workflow'

export interface SpeechSample {
  alias: string
  from: string
  id: string
  text: string
}

export interface SpeechExcerpt extends Omit<SpeechSample, 'text'> {
  line: number
  start?: number
  length?: number
}

function excerpt(source: string, { line, start = 1, length }: SpeechExcerpt) {
  if (![line, start, length ?? 1].every(n => Number.isSafeInteger(n) && n > 0))
    throw new Error('行号、起始位置和长度必须是正整数')
  // Count Unicode code points for user-facing positions, including emoji.
  const row = source.split(/\r\n?|\n/, line)[line - 1]
  if (!row)
    throw new Error('指定行不存在或为空')
  let text = ''
  let index = 0
  for (const char of row) {
    if (++index < start)
      continue
    text += char
    if (text.length > 300)
      throw new Error('试音原文过长，请缩小选择范围')
    if (index - start + 1 === length)
      break
  }
  if (index < start || (length !== undefined && index - start + 1 !== length))
    throw new Error('试音片段超出指定行')
  return text
}

interface SpeechInput {
  text: string
  voice: string
  speed: number
  binding: ToolPin
}

interface SpeechQuote {
  destination: string
  currency: string
  maximumMicros: number
}

interface Word {
  text: string
  start: number
  end: number
}

export interface SpeechAdapter {
  // Must be a local estimate. No text is sent before the user approves the plan.
  quote: (input: SpeechInput) => SpeechQuote
  synthesize: (input: SpeechInput, limit: SpeechQuote, requestId: string) => Promise<{
    wav: Uint8Array
    duration: number
    words?: Word[]
    usage?: { characters: number, voices: number }
    reviewUsage?: boolean
  }>
}

const receiptSchema = T.Object({
  startedAt: T.Optional(T.String()),
  projectId: T.String(),
  runId: T.String(),
  requestId: T.String(),
  planId: T.String({ pattern: '^[a-f0-9]{64}$' }),
  output: T.String(),
  status: T.Union([
    T.Literal('unknown'),
    T.Literal('received'),
    T.Literal('incompatible'),
  ]),
  quote: T.Object({
    destination: T.String(),
    currency: T.String(),
    maximumMicros: T.Integer(),
  }),
  duration: T.Optional(T.Number()),
  usage: T.Optional(T.Object({
    characters: T.Integer({ minimum: 0 }),
    voices: T.Integer({ minimum: 0 }),
  })),
  reviewUsage: T.Optional(T.Boolean()),
  words: T.Optional(T.Array(T.Object({
    text: T.String(),
    start: T.Number(),
    end: T.Number(),
  }))),
})

function recordName(requestId: string) {
  if (!/^[a-f0-9-]{36}$/.test(requestId))
    throw new Error('无效的请求 ID')
  return `speech-${requestId}.json`
}

async function readReceipt(ctx: Project, requestId: string) {
  const path = await localFile(ctx.meta, recordName(requestId), 1024 * 1024)
  const data = Value.Clean(receiptSchema, JSON.parse(await readFile(path, 'utf8')))
  if (!Value.Check(receiptSchema, data) || data.projectId !== ctx.projectId || data.requestId !== requestId)
    throw new Error('试音记录与项目不匹配')
  return data
}

export async function speechReceipt(project: string, requestId: string) {
  return readReceipt(await openProject(project), requestId)
}

// Successful mutations rotate the request ID. A record for the current ID
// means dispatch started but the corresponding state commit did not finish.
export async function unsettledSpeech(ctx: Project, run: Run) {
  if (!await fileInfo(join(ctx.meta, recordName(run.requestId))))
    return
  const receipt = await readReceipt(ctx, run.requestId)
  if (receipt.runId !== run.runId)
    throw new Error('试音记录与运行不匹配')
  return {
    ...receipt,
    receiptId: createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
  }
}

async function planSpeech(ctx: Project, run: Run, workflow: Workflow, sample: SpeechSample | SpeechExcerpt, access: ToolAccess) {
  const { alias, from, id } = sample
  const { manifest } = workflow
  const cap = manifest.requires?.capabilities?.[alias]
  const output = manifest.artifacts?.[id]
  if (run.status !== 'active' || run.artifacts.some(a => a.status === 'pending'))
    throw new Error('请先恢复运行并完成当前审阅')
  if (!cap || (cap.capability ?? alias) !== 'speech.synthesize' || (cap.stage && cap.stage !== run.stage))
    throw new Error('当前阶段不支持试音')
  if (output?.type !== 'audio' || (output.stage && output.stage !== run.stage))
    throw new Error('请指定当前阶段的音频产物')
  const io = manifest.permissions?.filesystem
  if (!io?.read?.includes('project') || !io.write?.includes('project'))
    throw new Error('试音需要项目内读写权限声明')
  const binding = run.toolPins?.[alias]
  const { voiceId: voice, voiceSpeed: speed = 1 } = run.config
  if (!binding || !access.speech || typeof voice !== 'string' || !voice || typeof speed !== 'number' || speed <= 0)
    throw new Error('需要已授权的试音工具、音色和语速')
  const report = await diagnose(workflow, run, { run, access })
  if (!report.ready || report.bindings[alias] !== binding.tool)
    throw new Error('当前阶段未就绪或试音授权失效')
  const source = currentArtifacts(run).find(a => a.id === from && a.status === 'approved')
  if (!source?.mimeType.startsWith('text/') || (await changedFiles(ctx, [source])).length)
    throw new Error('试音需要未改动的已审文稿')
  const file = await localFile(ctx.meta, `objects/${source.digest}`, 1024 * 1024)
  const bytes = await readFile(file)
  if (createHash('sha256').update(bytes).digest('hex') !== source.digest)
    throw new Error('文稿快照已损坏')
  const script = bytes.toString('utf8')
  const text = 'text' in sample
    ? sample.text
    : excerpt(script, sample)
  if (!text.trim() || !text.isWellFormed() || text.length > 300 || /[\r\n]/.test(text) || !script.includes(text))
    throw new Error('请选择已审文稿中不超过 300 字符的单行原文')
  const input = {
    text,
    voice,
    speed,
    binding: { ...binding },
  }
  const { destination, currency, maximumMicros } = access.speech.quote(structuredClone(input))
  if (!destination || !/^[A-Z]{3}$/.test(currency) || !Number.isSafeInteger(maximumMicros) || maximumMicros < 0)
    throw new Error('缺少有效的试音接收方或费用上限')
  const plan = {
    projectId: ctx.projectId,
    runId: run.runId,
    requestId: run.requestId,
    revision: run.revision,
    packageDigest: run.workflow.digest,
    alias,
    id,
    from,
    sourceRevision: source.revision,
    sourceDigest: source.digest,
    input,
    quote: { destination, currency, maximumMicros },
    output: `${id}-${run.requestId}.wav`,
    timestamps: cap.features?.includes('word-timestamps') ?? false,
  }
  return {
    ...plan,
    planId: createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
  }
}

export async function previewSpeech(project: string, sample: SpeechSample | SpeechExcerpt, access: ToolAccess) {
  const ctx = await openProject(project)
  const run = await projectRun(ctx)
  if (await unsettledSpeech(ctx, run))
    throw new Error('已有试音请求，请先核对服务回执')
  return planSpeech(ctx, run, await openInstalled(run.workflow), sample, access)
}

function validWords(words: Word[] | undefined, duration: number, text: string) {
  if (!Array.isArray(words) || !words.length || words.length > 600)
    return false
  let end = 0
  let offset = 0
  for (const word of words) {
    if (!word || typeof word.text !== 'string' || !word.text.trim() || !text.includes(word.text, offset)
      || !Number.isFinite(word.start) || !Number.isFinite(word.end)
      || word.start < end || word.end <= word.start || word.end > duration) {
      return false
    }
    offset = text.indexOf(word.text, offset) + word.text.length
    end = word.end
  }
  return true
}

export async function synthesizeSample(ctx: Project, run: Run, workflow: Workflow, sample: SpeechSample & { allow: string }, access?: ToolAccess) {
  if (!access?.speech)
    throw new Error('缺少受信任的试音适配器')
  const record = join(ctx.meta, recordName(run.requestId))
  const plan = await planSpeech(ctx, run, workflow, sample, access)
  if (plan.planId !== sample.allow)
    throw new Error('试音计划有变化，请重新预览并确认')
  const output = join(ctx.root, plan.output)
  if (await fileInfo(output))
    throw new Error('试音目标文件已存在')
  const { input, projectId, runId, requestId, planId, quote } = plan
  const receipt = {
    startedAt: new Date().toISOString(),
    projectId,
    runId,
    requestId,
    planId,
    quote,
    output: plan.output,
  }
  // Record dispatch before calling an adapter. A crash or timeout must not replay a charge.
  await writeFile(record, JSON.stringify({ ...receipt, status: 'unknown' }), { flag: 'wx', flush: true, mode: 0o600 })
  let result
  try {
    result = await access.speech.synthesize(structuredClone(input), { ...plan.quote }, run.requestId)
  }
  catch {
    throw new Error('试音结果未知，请先核对服务回执')
  }
  const { wav, duration, words } = result
  if (!(wav instanceof Uint8Array) || wav.byteLength <= 44 || wav.byteLength > 16 * 1024 * 1024)
    throw new Error('试音音频大小无效，请核对服务回执')
  await writeFile(output, wav, { flag: 'wx', mode: 0o600 })
  const usage = result.usage
    ? { characters: result.usage.characters, voices: result.usage.voices }
    : undefined
  if (result.reviewUsage) {
    await atomicWrite(record, JSON.stringify({
      ...receipt,
      usage,
      reviewUsage: true,
      status: 'incompatible',
    }))
    throw new Error('服务用量缺失或超出试音估算，请核对费用。音频和回执已保留')
  }
  const ok = Number.isFinite(duration) && duration > 0 && validWords(words, duration, input.text)
  if (!Number.isFinite(duration) || duration <= 0 || (plan.timestamps && !ok)) {
    await atomicWrite(record, JSON.stringify({ ...receipt, usage, status: 'incompatible' }))
    throw new Error('时长或词级时间戳无效，已保留试音文件和回执')
  }
  await submit(ctx, run, workflow.manifest, sample.id, plan.output, [sample.from])
  await atomicWrite(record, JSON.stringify({
    ...receipt,
    status: 'received',
    usage,
    duration,
    words: ok
      ? words!.map(({ text, start, end }) => ({ text, start, end }))
      : undefined,
  }))
}
