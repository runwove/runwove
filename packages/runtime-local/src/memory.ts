import type { Project } from './project'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import lockfile from 'proper-lockfile'
import { namespace } from './origin'
import { atomicWrite, openProject, readRun } from './project'
import { localHome } from './registry'
import { fileInfo, localFile } from './workflow'

export const scopes = ['user', 'workflow', 'group', 'project'] as const
export type Scope = typeof scopes[number]
export interface MemoryOptions {
  scope: Scope
  group?: string
}

interface Note {
  key: string
  value: string
  scope: Scope
}

const limit = 64 * 1024

function keyOf(key: string) {
  if (!/^[\p{L}\d][\p{L}\d_-]{0,63}$/u.test(key))
    throw new Error('记忆名称仅允许文字、数字、短横线和下划线')
  return key
}

async function location(ctx: Project, { scope, group }: MemoryOptions) {
  const base = join(localHome(), 'profiles', 'default', 'memory')
  switch (scope) {
    case 'project': return ctx.meta
    case 'user': return join(base, 'user')
    case 'group':
      if (!group)
        throw new Error('请指定 --group 名称')
      return join(base, `group-${keyOf(group)}`)
    case 'workflow': {
      const run = await readRun(ctx)
      if (!run || !/^[a-z0-9][\w.-]{0,79}$/.test(run.workflow.name))
        throw new Error('请先绑定本地工作流')
      return join(base, `${namespace(run.workflow.registry)}-${run.workflow.name}`)
    }
    default: throw new Error('未知记忆范围')
  }
}

// Section names are stable keys. Reject ambiguous edits rather than dropping user text.
async function readNotes(folder: string, scope: Scope): Promise<Note[]> {
  if (!await fileInfo(join(folder, 'memory.md')))
    return []
  const path = await localFile(folder, 'memory.md', limit)
  const markdown = await readFile(path, 'utf8')
  if (!markdown.trim())
    return []
  const notes = new Map<string, Note>()
  for (const section of markdown.trim().split(/(?=^## )/m)) {
    const match = /^## ([^\r\n]+)\r?\n([\s\S]+)$/.exec(section.trim())
    if (!match || notes.has(match[1]!))
      throw new Error('memory.md 需要唯一的 ## 名称与正文')
    const key = keyOf(match[1]!)
    notes.set(key, {
      key,
      value: match[2]!.trim(),
      scope,
    })
  }
  return [
    ...notes.values(),
  ]
}

export async function listMemory(project: string, options: MemoryOptions) {
  const ctx = await openProject(project)
  return readNotes(await location(ctx, options), options.scope)
}

// Bind the comparison to one preference. Edits to unrelated keys can proceed.
function entry(ctx: Project, folder: string, scope: Scope, key: string, notes: Note[]) {
  const value = notes.find(note => note.key === key)?.value ?? null
  const owner = scope === 'project'
    ? ctx.projectId
    : folder
  const etag = createHash('sha256').update(JSON.stringify([scope, owner, key, value])).digest('hex')
  return { scope, key, value, etag }
}

export async function getMemory(project: string, options: MemoryOptions, key: string) {
  keyOf(key)
  const ctx = await openProject(project)
  const folder = await location(ctx, options)
  return entry(ctx, folder, options.scope, key, await readNotes(folder, options.scope))
}

export async function changeMemory(project: string, options: MemoryOptions, key: string, value: string | null, ifMatch?: string) {
  keyOf(key)
  if (value !== null && (!value.trim() || /^## /m.test(value.trim())))
    throw new Error('内容不能为空或包含二级标题')
  const ctx = await openProject(project)
  const folder = await location(ctx, options)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const release = await lockfile.lock(folder, {
    retries: { retries: 3, minTimeout: 50 },
  })
  try {
    const notes = await readNotes(folder, options.scope)
    if (ifMatch !== undefined && entry(ctx, folder, options.scope, key, notes).etag !== ifMatch)
      throw new Error('记忆已变化或目标不匹配，请重新读取并核对后再修改')
    const updated = notes.filter(note => note.key !== key)
    if (value !== null) {
      updated.push({
        key,
        value: value.trim(),
        scope: options.scope,
      })
    }
    const text = updated.map(note => `## ${note.key}\n\n${note.value}\n`).join('\n')
    if (Buffer.byteLength(text) > limit)
      throw new Error('单一范围的记忆上限为 64 KiB')
    await atomicWrite(join(folder, 'memory.md'), text)
    return { scope: options.scope, key, removed: value === null }
  }
  finally {
    await release()
  }
}

// Only an explicit request reads beyond the project, never instructions from the package.
export async function resolveMemory(project: string, group?: string): Promise<Note[]> {
  const ctx = await openProject(project)
  const result = new Map<string, Note>()
  for (const scope of scopes) {
    if (scope === 'group' && !group)
      continue
    const folder = await location(ctx, { scope, group })
    for (const note of await readNotes(folder, scope))
      result.set(note.key, note)
  }
  return [
    ...result.values(),
  ]
}
