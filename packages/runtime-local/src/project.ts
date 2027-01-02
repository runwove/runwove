import type { Static } from '@sinclair/typebox'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Type as T } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import lockfile from 'proper-lockfile'
import { parse, stringify } from 'yaml'
import { trackProject } from './discovery'
import { fileInfo, localFile } from './workflow'

const uuid = T.String({ pattern: '^[a-f0-9-]{36}$' })
const digest = T.String({ pattern: '^[a-f0-9]{64}$' })
const installation = T.Object({
  name: T.String(),
  version: T.String(),
  digest,
  registry: T.Optional(T.Object({
    origin: T.String(),
    author: T.String(),
  }, { additionalProperties: false })),
})
const project = T.Object({
  schemaVersion: T.Literal(1),
  projectId: uuid,
  title: T.String(),
})

const artifact = T.Object({
  id: T.String(),
  revision: T.Integer({ minimum: 1 }),
  stage: T.String(),
  path: T.String(),
  digest,
  size: T.Integer({ minimum: 1 }),
  mimeType: T.String(),
  upstream: T.Array(T.Integer()),
  feedback: T.Optional(T.String()),
  status: T.Union([
    T.Literal('pending'),
    T.Literal('approved'),
    T.Literal('stale'),
    T.Literal('rejected'),
  ]),
})

const toolPin = T.Object({
  tool: T.String(),
  version: T.String(),
  digest: T.String(),
  capability: T.String(),
  contract: T.String(),
  model: T.Optional(T.String()),
  connection: T.Optional(T.String()),
  alias: T.Optional(T.String()),
}, { additionalProperties: false })

const state = T.Object({
  schemaVersion: T.Literal(1),
  projectId: uuid,
  runId: uuid,
  requestId: uuid,
  revision: T.Integer({ minimum: 1 }),
  workflow: installation,
  toolPins: T.Optional(T.Record(T.String(), toolPin)),
  stage: T.String(),
  status: T.Union([
    T.Literal('active'),
    T.Literal('paused'),
    T.Literal('completed'),
    T.Literal('cancelled'),
  ]),
  inputs: T.Record(T.String(), T.Unknown()),
  config: T.Record(T.String(), T.Unknown()),
  artifacts: T.Array(artifact),
  feedback: T.Optional(T.String()),
  receipts: T.Array(T.Object({
    requestId: uuid,
    fingerprint: digest,
    revision: T.Integer(),
  })),
})

export type ToolPin = Static<typeof toolPin>
export type Run = Static<typeof state>
export type Artifact = Static<typeof artifact>
export interface Project {
  root: string
  meta: string
  projectId: string
  title: string
}

const maxStateBytes = 16 * 1024 * 1024

export async function createProject(path: string) {
  await mkdir(path, { recursive: true })
  const root = await realpath(path)
  const meta = join(root, '.runwove')
  if (await fileInfo(meta))
    throw new Error('项目已存在，请使用 status 或 resume')
  const temp = await mkdtemp(join(root, '.runwove-init-'))
  const info = {
    schemaVersion: 1,
    projectId: randomUUID(),
    title: basename(root),
  }
  try {
    await writeFile(join(temp, 'project.yaml'), stringify(info), { mode: 0o600 })
    await mkdir(join(temp, 'objects'))
    await mkdir(join(temp, 'history'))
    await rename(temp, meta)
    return {
      root,
      ...info,
      ...await trackProject({ root, ...info }),
    }
  }
  finally {
    await rm(temp, { force: true, recursive: true })
  }
}

export async function openProject(path: string): Promise<Project> {
  const root = await realpath(path)
  const file = await localFile(root, '.runwove/project.yaml', 16384)
  const data: unknown = parse(await readFile(file, 'utf8'), { maxAliasCount: 0, prettyErrors: false })
  if (!Value.Check(project, data))
    throw new Error('无效的 project.yaml')
  const meta = join(root, '.runwove')
  for (const folder of ['objects', 'history']) {
    if (!(await fileInfo(join(meta, folder)))?.isDirectory())
      throw new Error(`项目目录缺失或不是普通目录 ${folder}`)
  }
  return {
    root,
    meta,
    projectId: data.projectId,
    title: data.title,
  }
}

export async function readRun(ctx: Project): Promise<Run | undefined> {
  if (!await fileInfo(join(ctx.meta, 'state.json')))
    return
  return readState(ctx, 'state.json')
}

async function readState(ctx: Project, name: string) {
  const file = await localFile(ctx.meta, name, maxStateBytes)
  const data: unknown = JSON.parse(await readFile(file, 'utf8'))
  if (!Value.Check(state, data) || data.projectId !== ctx.projectId)
    throw new Error('项目状态无效或项目 ID 不匹配')
  // Older projects kept only the latest rejection on the run. Migrate in memory
  // so inspecting a snapshot never rewrites the project or its history.
  if (data.feedback !== undefined) {
    const rejected = data.artifacts.findLast(item => item.status === 'rejected')
    if (rejected)
      rejected.feedback ??= data.feedback
  }
  syncFeedback(data)
  return data
}

// Keep the existing status field for clients resuming the current task.
function syncFeedback(run: Run) {
  const latest = run.artifacts.at(-1)
  if (latest?.status === 'rejected' && latest.stage === run.stage && latest.feedback !== undefined)
    run.feedback = latest.feedback
  else
    delete run.feedback
}

export async function projectRun(ctx: Project, runId?: string): Promise<Run> {
  if (runId !== undefined && !Value.Check(uuid, runId))
    throw new Error('无效的运行 ID')
  const current = await readRun(ctx)
  if (current && (runId === undefined || current.runId === runId))
    return current
  if (!runId)
    throw new Error('项目尚未开始运行')
  const archived = await readState(ctx, `history/${runId}.json`)
  if (archived.runId !== runId || !['completed', 'cancelled'].includes(archived.status))
    throw new Error('历史运行与请求不匹配')
  return archived
}

export async function listRuns(project: string) {
  const ctx = await openProject(project)
  const current = await readRun(ctx)
  const files = await readdir(join(ctx.meta, 'history'), { withFileTypes: true })
  const archived = files.filter(f => f.isFile() && f.name.endsWith('.json'))
    .map(f => f.name.slice(0, -5))
    .filter(id => Value.Check(uuid, id) && id !== current?.runId)
    .sort()
  return { projectId: ctx.projectId, current: current?.runId, archived }
}

// The run, artifact references and idempotency receipts commit in one rename.
async function persist(target: string, run: Run) {
  const text = JSON.stringify(run, null, 2)
  if (Buffer.byteLength(text) > maxStateBytes)
    throw new Error('项目状态过大')
  await atomicWrite(target, text)
}

export async function atomicWrite(target: string, text: string) {
  const tmp = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, text, { flag: 'wx', mode: 0o600, flush: true })
    await rename(tmp, target)
  }
  finally {
    await rm(tmp, { force: true })
  }
}

export async function withProjectLock<T>(ctx: Project, operation: () => Promise<T>) {
  const release = await lockfile.lock(ctx.meta, {
    retries: { retries: 4, minTimeout: 30, maxTimeout: 250 },
  })
  try {
    return await operation()
  }
  finally {
    await release()
  }
}

export async function mutate(ctx: Project, change: (previous?: Run) => Promise<Run>) {
  return withProjectLock(ctx, async () => {
    const previous = await readRun(ctx)
    const previousId = previous?.runId
    const revision = previous?.revision
    const run = await change(previous)
    if (previousId === run.runId && revision === run.revision)
      return run
    syncFeedback(run)
    if (!Value.Check(state, run))
      throw new Error('无法保存无效状态')
    if (previous && previousId !== run.runId)
      await persist(join(ctx.meta, 'history', `${previous.runId}.json`), previous)
    await persist(join(ctx.meta, 'state.json'), run)
    return run
  })
}
