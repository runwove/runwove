import type { ToolAccess } from './capabilities'
import type { Project, Run } from './project'
import type { Workflow } from './workflow'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import lockfile from 'proper-lockfile'
import { pinTool, sameBinding } from './capabilities'
import { minimaxOffer } from './minimax'
import { namespace } from './origin'
import { atomicWrite } from './project'
import { localHome } from './registry'
import { fileInfo, localFile } from './workflow'

type Storage = 'system' | 'keyutils'
interface Connection {
  id: string
  storage: Storage
  grants: Record<string, string>
}

const keyPattern = /^[\x21-\x7E]{12,2048}$/
const filename = 'minimax.json'
const message = '系统凭据存储不可用，请解锁密钥服务或检查当前 Linux 密钥会话'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function folder(create = false) {
  let dir = localHome()
  if (create)
    await mkdir(dir, { mode: 0o700, recursive: true })
  for (const part of ['profiles', 'default']) {
    dir = join(dir, part)
    if (create)
      await mkdir(dir, { mode: 0o700, recursive: true })
    const info = await fileInfo(dir)
    if (info && !info.isDirectory())
      throw new Error('服务配置目录不可用')
  }
  return dir
}

export async function connections(): Promise<Connection[]> {
  const dir = await folder()
  if (!await fileInfo(join(dir, filename)))
    return []
  try {
    const data = JSON.parse(await readFile(await localFile(dir, filename, 1024 * 1024), 'utf8'))
    if (!Array.isArray(data) || data.length > 16)
      throw new Error(message)
    return data.map(({ id, storage, grants }) => {
      if (typeof id !== 'string' || !uuid.test(id) || !['system', 'keyutils'].includes(storage)
        || !grants || typeof grants !== 'object' || Array.isArray(grants)
        || Object.entries(grants).some(([key, value]) => !/^[0-9a-f]{64}$/.test(key) || typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))) {
        throw new Error(message)
      }
      return { id, storage, grants }
    })
  }
  catch {
    throw new Error('本机服务配置无效，请检查配置文件')
  }
}

export async function change<T>(edit: (records: Connection[]) => Promise<T>) {
  const dir = await folder(true)
  const unlock = await lockfile.lock(dir, {
    retries: { retries: 3, minTimeout: 40, maxTimeout: 200 },
  })
  try {
    const records = await connections()
    const result = await edit(records)
    const text = JSON.stringify(records)
    if (text.length > 1024 * 1024)
      throw new Error('本机授权记录过多')
    await atomicWrite(join(dir, filename), text)
    return result
  }
  finally {
    await unlock()
  }
}

// A missing desktop keychain never silently downgrades to another store.
async function entry({ id, storage }: Connection) {
  const { AsyncEntry } = await import('@napi-rs/keyring')
  return new AsyncEntry(`Runwove.MiniMax.${hash(localHome())}`, id, {
    linux: {
      store: storage === 'system'
        ? 'secret-service'
        : 'keyutils',
    },
  })
}

export async function readKey(record: Connection) {
  try {
    const value = await (await entry(record)).getPassword()
    if (value && keyPattern.test(value))
      return value
  }
  catch { /* Do not forward native diagnostics or credential content. */ }
  throw new Error(message)
}

export async function listProviders() {
  const items = await connections()
  return {
    linux: process.platform === 'linux',
    connections: await Promise.all(items.map(async record => ({
      id: record.id,
      provider: 'minimax',
      storage: record.storage,
      grants: Object.keys(record.grants).length,
      available: await readKey(record).then(() => true, () => false),
    }))),
  }
}

export async function addMiniMax(secret: unknown, storage: unknown) {
  if (typeof secret !== 'string' || !keyPattern.test(secret))
    throw new Error('请填写有效的 MiniMax API Key')
  if (storage !== 'system' && !(process.platform === 'linux' && storage === 'keyutils'))
    throw new Error('不支持此凭据存储')
  const record: Connection = {
    id: randomUUID(),
    storage,
    grants: {},
  }
  let saved = false
  try {
    return await change(async (items) => {
      if (items.length >= 16)
        throw new Error('请先移除不用的连接')
      try {
        await (await entry(record)).setPassword(secret)
        saved = true
        if (await readKey(record) !== secret)
          throw new Error(message)
      }
      catch {
        throw new Error(message)
      }
      items.push(record)
      return { id: record.id }
    })
  }
  catch (error) {
    if (saved)
      await entry(record).then(item => item.deleteCredential()).catch(() => {})
    throw error
  }
}

export async function removeProvider(id: string) {
  return change(async (items) => {
    const i = items.findIndex(item => item.id === id)
    if (i < 0)
      throw new Error('连接不存在')
    try {
      await (await entry(items[i]!)).deleteCredential()
    }
    catch {
      throw new Error(message)
    }
    items.splice(i, 1)
    return { removed: true }
  })
}

export function scope(ctx: Project, run: Run, alias: string) {
  return hash([
    ctx.root,
    ctx.projectId,
    run.workflow.name,
    run.workflow.version,
    run.workflow.digest,
    ...run.workflow.registry
      ? [
          namespace(run.workflow.registry),
        ]
      : [],
    alias,
  ])
}

export function grantFor(record: Connection) {
  return hash(pinTool(minimaxOffer(record.id)))
}

export function granted(ctx: Project, run: Run, alias: string, record: Connection) {
  const pin = run.toolPins?.[alias]
  return pin && sameBinding(pin, minimaxOffer(record.id)) && record.grants[scope(ctx, run, alias)] === grantFor(record)
}

export function speechRequirements(workflow: Workflow, run: Run) {
  return Object.entries(workflow.manifest.requires?.capabilities ?? {})
    .filter(([alias, req]) => (req.capability ?? alias) === 'speech.synthesize' && Object.entries(req.requiredWhen ?? {}).every(([k, v]) => run.config[k] === v))
}

export async function providerAccess(ctx: Project, run: Run, workflow: Workflow): Promise<ToolAccess | undefined> {
  const aliases = speechRequirements(workflow, run).map(([alias]) => alias)
  if (!aliases.length)
    return
  const records = await connections().catch(() => [])
  const active = new Set<string>()
  for (const record of records) {
    if (aliases.some(alias => granted(ctx, run, alias, record)) && await readKey(record).then(() => true, () => false))
      active.add(record.id)
  }
  return {
    offers: records.map(item => minimaxOffer(item.id)),
    isAuthorized: (project, alias, offer) => project.projectId === ctx.projectId && project.workflow.digest === run.workflow.digest
      && records.some(item => active.has(item.id) && granted(ctx, run, alias, item) && sameBinding(offer, minimaxOffer(item.id))),
  }
}
