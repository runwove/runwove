import type { Installation, RegistrySource } from '@runwove/runtime-local'
import type { HostManifest } from '@runwove/schema'
import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'
import { comparePublication, inspectPublication, installWorkflow, packWorkflow, prepareWorkflow, validOrigin } from '@runwove/runtime-local'

import { savedSession } from './login'

const maxZip = 2 * 1024 * 1024
const idPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const hashPattern = /^[a-f0-9]{64}$/

const submissionStates = new Set([
  'pending',
  'published',
  'rejected',
  'revoked',
])

function hash(value: Uint8Array | string) {
  return createHash('sha256').update(value).digest('hex')
}

async function session() {
  const file = process.env.RUNWOVE_REGISTRY_SESSION
  if (!file)
    return savedSession()
  if (!isAbsolute(file))
    throw new Error('外部测试会话路径必须为绝对路径')
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 4096 || (process.platform !== 'win32' && (info.mode & 0o077)))
      throw new Error('注册中心会话无效')
    const { origin, token } = JSON.parse(await readFile(file, 'utf8'))
    if (!validOrigin(origin)
      || typeof token !== 'string' || !hashPattern.test(token)) {
      throw new Error('注册中心会话无效')
    }
    return { origin, token }
  }
  catch {
    throw new Error('注册中心会话无效，请检查服务地址、凭证和文件权限')
  }
}

async function limited(response: Response, limit: number) {
  if (!response.body || Number(response.headers.get('content-length')) > limit)
    throw new Error('注册中心内容为空或超过限制')
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit)
      throw new Error('注册中心响应超过限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(response: Response, limit: number) {
  const data = await limited(response, limit)
  try {
    return JSON.parse(data.toString('utf8'))
  }
  catch {
    throw new Error('注册中心响应格式无效')
  }
}

async function client() {
  const { origin, token } = await session()
  // A share link can identify a version, but can never choose where credentials go.
  async function send(path: string, method = 'GET', options: { digest?: string, revision?: string, body?: Buffer<ArrayBuffer> } = {}) {
    const { digest, revision, body } = options
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
    if (digest)
      headers['X-Runwove-Digest'] = digest
    if (revision)
      headers['X-Runwove-Subscription'] = revision
    if (body)
      headers['Content-Type'] = 'application/zip'
    const response = await fetch(`${origin}/v1/${path}`, {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) {
      if (response.status === 409 && method === 'POST' && path === 'submissions') {
        const conflict = await readJson(response, 4096).catch(() => null)
        if (conflict?.error === 'immutable_version')
          throw new Error('此版本已有其他内容（HTTP 409），请用 submissions 核对原记录，修改后使用新版本号重新预览')
        throw new Error('提交冲突（HTTP 409），请重新核对工作流与提交计划')
      }
      await response.body?.cancel()
      if (response.status === 503 && method !== 'GET' && response.headers.get('X-Runwove-Mode') === 'read-only')
        throw new Error('注册中心只读维护中，未执行更改。请稍后重新预览并确认')
      if (response.status === 409 && method === 'DELETE')
        throw new Error('订阅已变化（HTTP 409），未执行取消。请重新查询订阅并核对目标')
      if (response.status === 404 && method === 'GET' && (path.startsWith('subscriptions/revoked?') || /^subscriptions\/revoked\/[^/]+$/.test(path)))
        throw new Error('找不到已下架的订阅或注册中心不支持此查询（HTTP 404）')
      if (response.status === 404 && method === 'GET' && path.startsWith('subscriptions/'))
        throw new Error('当前账号无可下载的原订阅（HTTP 404），请核对账号和版本是否仍在分发')
      throw new Error(`注册中心拒绝请求（HTTP ${response.status}），请检查会话、版本和授权`)
    }
    return response
  }
  async function json(path: string, body?: Buffer<ArrayBuffer>, digest?: string) {
    const response = await send(path, body ? 'POST' : 'GET', { digest, body })
    return readJson(response, maxZip)
  }
  // Do not let a preview for one session authorize a write under another account.
  function confirm(plan: object, allow?: string) {
    const planId = createHmac('sha256', token).update(JSON.stringify(plan)).digest('hex')
    if (allow !== undefined && allow !== planId)
      throw new Error('确认计划不一致，请重新预览并核对目标、版本和权限')
    return planId
  }
  return { origin, send, json, confirm }
}

interface Release {
  id: string
  author: string
  name: string
  version: string
  digest: string
  archiveHash: string
  size: number
  manifest: HostManifest
  files: string[]
  state: string
  subscribed?: boolean
  subscriptionRevision?: string
  recommended?: Pin | null
}

function verifyRelease(release: Release, id?: string) {
  const { manifest, digest, archiveHash, size } = release
  if (typeof release.id !== 'string' || !idPattern.test(release.id) || (id && id !== release.id)
    || typeof digest !== 'string' || !hashPattern.test(digest) || typeof archiveHash !== 'string' || !hashPattern.test(archiveHash)
    || !Number.isSafeInteger(size) || size < 1 || size > maxZip
    || !manifest?.author || manifest.author !== release.author
    || !manifest.version || manifest.version !== release.version || manifest.name !== release.name) {
    throw new Error('注册中心返回的版本标识或清单无效')
  }
}

async function temporary<T>(use: (path: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'runwove-registry-'))
  try {
    return await use(join(root, 'workflow.zip'))
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}

export async function whoami() {
  const api = await client()
  const { handle, role } = await api.json('me')
  return { origin: api.origin, handle, role }
}

async function publicationDiff(api: Awaited<ReturnType<typeof client>>, draft: Awaited<ReturnType<typeof inspectPublication>>) {
  const { name, author } = draft.manifest
  const result = await api.json(`submissions/baseline?name=${encodeURIComponent(name)}`)
  if (result?.author !== author || result.name !== name)
    throw new Error('未能核对作者或工作流，请检查登录账号和注册中心版本')
  const base = result.base
  if (base === null)
    return null
  try {
    if (!validPin(base))
      throw new Error('invalid pin')
    return {
      from: { id: base.id, version: base.version, digest: base.digest },
      ...comparePublication(draft, base),
    }
  }
  catch {
    throw new Error('注册中心返回的对照版本无效，请核对版本与文件摘要')
  }
}

export async function checkPublication(source: string) {
  const { report } = await inspectPublication(source)
  if (!report.ready)
    return { ...report, zipBytes: null }
  // Only stage eligible files. Pin the second read to the inspected bytes.
  const zipBytes = await temporary(async (path) => {
    await packWorkflow(source, path, report.digest)
    return (await lstat(path)).size
  })
  if (zipBytes > maxZip) {
    report.ready = false
    report.findings.push({ code: 'registry_limit', path: 'workflow.zip', message: '注册中心要求 ZIP 不超过 2 MiB' })
  }
  return { ...report, zipBytes }
}

export async function publish(source: string, allow?: string, compareStable = false) {
  const draft = await inspectPublication(source)
  const { report, manifest, locked } = draft
  if (!report.ready)
    throw new Error(`${report.findings.map(item => `${item.path} · ${item.message}`).join('\n')}\n请先运行 publish --check 并处理阻塞项`)
  const { name, version, title, description, author, license, permissions } = manifest
  const api = await client()
  const plan = {
    operation: 'publish',
    origin: api.origin,
    name,
    version,
    title,
    description,
    author,
    license,
    permissions,
    environment: manifest.environment,
    packages: locked,
    capabilities: manifest.requires?.capabilities,
    tools: manifest.tools,
    files: report.files,
    bytes: report.bytes,
    digest: report.digest,
    comparison: compareStable
      ? await publicationDiff(api, draft)
      : undefined,
  }
  const planId = api.confirm(plan, allow)
  if (!allow)
    return { ...plan, planId }

  return temporary(async (path) => {
    // The comparison endpoint already authenticates an author and echoes their handle.
    if (!compareStable) {
      const account = await api.json('me')
      if (account?.role !== 'author' || account.handle !== author)
        throw new Error('请使用与清单 author 一致的作者账号，未上传工作流')
    }
    await packWorkflow(source, path, plan.digest)
    const body = await readFile(path)
    if (body.length > maxZip)
      throw new Error('发布 ZIP 超过 2 MiB')
    const release: Release = await api.json('submissions', body, plan.digest)
    verifyRelease(release)
    if (!submissionStates.has(release.state) || release.digest !== plan.digest || release.author !== author || release.name !== name || release.version !== version)
      throw new Error('提交回执与已确认的版本不一致，请核对注册中心记录')
    return {
      id: release.id,
      state: release.state,
      digest: release.digest,
      link: `${api.origin}/v1/releases/${release.id}`,
    }
  })
}

type Pin = Pick<Release, 'id' | 'version' | 'digest'>
interface Candidate {
  author: string
  name: string
  from: Pin
  to: Pin
}

function validPin(pin: Pin) {
  return typeof pin?.id === 'string' && idPattern.test(pin.id)
    && typeof pin.digest === 'string' && hashPattern.test(pin.digest)
    && typeof pin.version === 'string' && !!pin.version
}

function validUpdate(item: Candidate) {
  return typeof item?.author === 'string' && !!item.author && typeof item.name === 'string' && !!item.name
    && validPin(item.from) && validPin(item.to) && item.from.id !== item.to.id
}

interface SubmissionSummary extends Pin {
  author: string
  name: string
  title: string
  state: string
  created: number
}
interface AuthorSummary extends SubmissionSummary {
  distribution?: {
    subscriptions: number
    issue: { problem: string, checked: number } | null
  } | null
}
interface Submission extends AuthorSummary {
  reviewed: number | null
  revoked: number | null
  reason: string | null
}

function timestamp(value: number | null) {
  return value !== null && Number.isSafeInteger(value) && value > 0
}

function releaseSummary(origin: string, item: SubmissionSummary) {
  if (!validPin(item) || !submissionStates.has(item.state) || !timestamp(item.created)
    || typeof item.author !== 'string' || !/^[a-z][a-z0-9-]{2,31}$/.test(item.author)
    || typeof item.name !== 'string' || !item.name || typeof item.title !== 'string' || !item.title.trim()) {
    throw new Error('注册中心返回的版本记录无效')
  }
  const { id, author, name, title, version, digest, state, created } = item
  return {
    id,
    author,
    name,
    title,
    version,
    digest,
    state,
    created,
    link: `${origin}/v1/releases/${id}`,
  }
}

function authorSummary(origin: string, item: AuthorSummary) {
  const pin = releaseSummary(origin, item)
  // Older registries omit this field. Never turn absent data into a zero.
  if (item.distribution == null)
    return pin
  const { subscriptions, issue } = item.distribution
  if (pin.state !== 'published' || !Number.isSafeInteger(subscriptions) || subscriptions < 0
    || (issue !== null && (!issue || !['missing', 'size', 'digest'].includes(issue.problem) || !timestamp(issue.checked)))) {
    throw new Error('注册中心返回的分发统计无效')
  }
  return {
    ...pin,
    distribution: {
      subscriptions,
      issue: issue && { problem: issue.problem, checked: issue.checked },
    },
  }
}

export async function submission(source: string) {
  const api = await client()
  const id = releaseId(api.origin, source)
  const item: Submission = await api.json(`submissions/${id}`)
  const summary = authorSummary(api.origin, item)
  const { state, reviewed, revoked, reason } = item
  const hasFeedback = state === 'rejected' || state === 'revoked'
  const validReason = reason === null || (hasFeedback && typeof reason === 'string'
    && !!reason.trim() && reason.length <= 500 && !reason.includes('\0'))
  if (summary.id !== id || !validReason
    || (state === 'pending'
      ? reviewed !== null
      : !timestamp(reviewed))
    || (state === 'revoked'
      ? !timestamp(revoked)
      : revoked !== null)) {
    throw new Error('注册中心返回的审核记录无效')
  }
  return {
    origin: api.origin,
    ...summary,
    reviewed,
    revoked,
    reason,
  }
}

function revokedSummary(origin: string, item: SubmissionSummary) {
  const pin = releaseSummary(origin, item)
  if (pin.state !== 'revoked')
    throw new Error('注册中心返回的订阅尚未下架')
  return { ...pin, link: `cloud:${pin.id}` }
}

async function list(path: 'releases' | 'subscriptions' | 'subscriptions/revoked' | 'updates' | 'submissions', offset = '0', match?: string, author?: string) {
  if (!/^\d{1,12}$/.test(offset))
    throw new Error('注册中心分页偏移无效')
  const params = new URLSearchParams({ offset })
  const revoked = path === 'subscriptions/revoked'
  if (match !== undefined) {
    if (!match.trim() || match.length > 4096 || match.includes('\0'))
      throw new Error('请提供有效的工作流标题、名称或名称@版本')
    params.set('match', match)
  }
  const api = await client()
  const directory = path === 'releases'
  const endpoint = author === undefined
    ? path
    : `authors/${author}`
  const { items, nextOffset, match: applied } = await api.json(`${endpoint}?${params}`)
  // Older registries silently ignore unknown query parameters.
  if (match !== undefined && applied !== match) {
    throw new Error(directory
      ? '注册中心未确认查找词，请在工作流目录逐页核对'
      : '注册中心未确认查找词，请用 subscriptions 逐页核对订阅')
  }
  if (!Array.isArray(items) || items.length > 20
    || (nextOffset !== null && (items.length !== 20 || nextOffset !== Number(offset) + items.length))
    || (path === 'subscriptions' && !items.every(validPin))
    || (path === 'updates' && !items.every(validUpdate))) {
    throw new Error('注册中心列表无效')
  }
  if (directory || match !== undefined || revoked) {
    const matches = items.map((item) => {
      const pin = revoked
        ? revokedSummary(api.origin, item)
        : releaseSummary(api.origin, item)
      if ((!revoked && pin.state !== 'published') || (author !== undefined && pin.author !== author)
        || (match !== undefined && ![pin.title, pin.name, `${pin.name}@${pin.version}`].includes(match))) {
        throw new Error(directory ? '注册中心返回了不匹配的工作流' : '注册中心返回了不匹配的订阅')
      }
      if (directory) {
        if (typeof item.isRecommended !== 'boolean')
          throw new TypeError('注册中心返回的推荐标记无效')
        return { ...pin, link: `${api.origin}/workflows/${pin.id}`, isRecommended: item.isRecommended }
      }
      return pin
    })
    return {
      origin: api.origin,
      match,
      items: matches,
      nextOffset,
    }
  }
  return {
    origin: api.origin,
    items: path === 'submissions'
      ? items.map(item => authorSummary(api.origin, item))
      : items,
    nextOffset,
  }
}

export async function catalog(offset?: string, match?: string, author?: string) {
  if (author !== undefined && !/^[a-z][a-z0-9-]{2,31}$/.test(author))
    throw new Error('请提供作者账号名，不含 @')
  return list('releases', offset, match, author)
}

export const submissions = (offset?: string) => list('submissions', offset)
export const subscriptions = (offset?: string, match?: string, revoked = false) => list(revoked ? 'subscriptions/revoked' : 'subscriptions', offset, match)
export const updates = (offset?: string) => list('updates', offset)

function releaseId(origin: string, source: string) {
  const prefix = ['cloud:', `${origin}/v1/releases/`, `${origin}/workflows/`].find(value => source.startsWith(value))
  const id = prefix
    ? source.slice(prefix.length)
    : ''
  if (!idPattern.test(id))
    throw new Error('请使用当前注册中心的版本链接或 cloud:版本ID')
  return id
}

function strings(values: unknown) {
  return Array.isArray(values) && values.every(item => typeof item === 'string')
}

export async function compare(base: string, target: string) {
  const api = await client()
  const from = releaseId(api.origin, base)
  const to = releaseId(api.origin, target)
  if (from === to)
    throw new Error('请选择两个不同的版本')
  const data = await api.json(`updates/${from}/${to}`)
  if (!validUpdate(data) || data.from.id !== from || data.to.id !== to
    || !strings(data.permissions?.added) || !strings(data.permissions?.removed)
    || ![
      'added',
      'removed',
      'modified',
      'unknown',
    ].every(key => strings(data.files?.[key]))
    || !Array.isArray(data.sections) || !data.sections.every((item: Record<string, unknown>) =>
    typeof item?.key === 'string' && 'before' in item && 'after' in item)) {
    throw new Error('注册中心返回的版本对比无效')
  }
  const { author, name, permissions, files, sections } = data
  return {
    origin: api.origin,
    author,
    name,
    from: data.from,
    to: data.to,
    permissions,
    files,
    sections,
  }
}

async function cancelSubscription<T extends { id: string }>(api: Awaited<ReturnType<typeof client>>, target: T, revision: unknown, impact: string, allow?: string) {
  if (typeof revision !== 'string' || !/^[a-f0-9]{32}$/.test(revision))
    throw new Error('无法核对订阅记录，已停止取消')
  const plan = { ...target, impact }
  // Bind consent to this subscription, including across a remove/add cycle.
  const planId = api.confirm({ ...plan, revision }, allow)
  if (!allow)
    return { ...plan, planId }
  const response = await api.send(`subscriptions/${target.id}`, 'DELETE', { revision })
  if (response.status !== 204)
    throw new Error('未收到有效的取消回执，请检查订阅列表')
  return { ...target, subscribed: false }
}

export async function removeRevoked(source: string, allow?: string) {
  const api = await client()
  const id = releaseId(api.origin, source)
  const item = await api.json(`subscriptions/revoked/${id}`)
  const pin = revokedSummary(api.origin, item)
  if (pin.id !== id)
    throw new Error('注册中心返回的订阅与目标不符')
  return cancelSubscription(api, {
    operation: 'unsubscribe',
    origin: api.origin,
    ...pin,
  }, item.subscriptionRevision, '此版本已下架。仅移除这条订阅记录，保留本机安装、项目及其他版本的订阅。', allow)
}

// Recommendations are advisory. They never choose the target or enter its approval.
function recommendation(origin: string, release: Release) {
  const pin = release.recommended
  if (pin == null)
    return pin
  if (!validPin(pin) || !/^\d+\.\d+\.\d+$/.test(pin.version)
    || !pin.version.split('.').every(n => Number.isSafeInteger(Number(n)) && String(Number(n)) === n)
    || (pin.id === release.id && (pin.digest !== release.digest || pin.version !== release.version))
    || (pin.id !== release.id && pin.version === release.version)) {
    return undefined
  }
  return {
    id: pin.id,
    version: pin.version,
    digest: pin.digest,
    link: `${origin}/v1/releases/${pin.id}`,
  }
}

export async function accessRelease(operation: 'subscribe' | 'unsubscribe' | 'install', source: string, allow?: string) {
  const api = await client()
  const id = releaseId(api.origin, source)
  const release: Release = await api.json(`releases/${id}`)
  verifyRelease(release, id)
  if (release.state !== 'published')
    throw new Error('此版本尚未发布或已经下架')
  const { author, name, version, digest, archiveHash, size } = release
  const target = {
    operation,
    origin: api.origin,
    id,
    author,
    name,
    version,
    digest,
    archiveHash,
    size,
  }
  if (operation === 'unsubscribe') {
    if (release.subscribed !== true)
      throw new Error('当前账号未订阅此版本，请用 subscriptions 核对订阅')
    return cancelSubscription(api, target, release.subscriptionRevision, '停止从注册中心下载和恢复此版本，保留本机安装、项目及其他版本的订阅。', allow)
  }
  if (operation === 'subscribe') {
    const plan = { ...target, manifest: release.manifest, files: release.files }
    const planId = api.confirm(plan, allow)
    if (!allow) {
      return {
        ...plan,
        planId,
        recommended: recommendation(api.origin, release),
      }
    }
    const response = await api.send(`subscriptions/${id}`, 'PUT', { digest })
    if (response.status !== 204)
      throw new Error('未收到有效的订阅回执，请检查订阅列表')
    return { ...target, subscribed: true }
  }

  if (release.subscribed === false)
    throw new Error('当前账号未订阅此版本，请先用 subscribe 预览并确认订阅，再单独确认安装')
  if (release.subscribed !== true)
    throw new Error('无法核对订阅状态，已停止下载')

  return withArchive(api, release, async ({ path, local, registry }) => {
    // The temporary filename changes on each preview. Keep the local install guard as a second check.
    const { planId: localId, diagnostics, installed, ...details } = local
    const plan = {
      ...details,
      ...target,
      source,
      network: true,
    }
    const planId = api.confirm({ ...plan, revision: release.subscriptionRevision }, allow)
    if (!allow) {
      return {
        ...plan,
        planId,
        diagnostics,
        installed,
      }
    }
    return installWorkflow(path, localId, registry)
  })
}

type Client = Awaited<ReturnType<typeof client>>
interface Archive {
  path: string
  local: Awaited<ReturnType<typeof prepareWorkflow>>
  registry: RegistrySource
}

async function withArchive<T>(api: Client, release: Release, use: (archive: Archive) => Promise<T>) {
  const { id, author, name, version, digest, archiveHash, size } = release
  return temporary(async (path) => {
    const bytes = await limited(await api.send(`releases/${id}/archive`), size)
    if (bytes.length !== size || hash(bytes) !== archiveHash)
      throw new Error('下载包与已发布文件不一致')
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
    const registry = { origin: api.origin, author }
    const local = await prepareWorkflow(path, registry)
    if (local.author !== author || local.workflow.digest !== digest || local.workflow.name !== name || local.workflow.version !== version)
      throw new Error('包内作者、版本或摘要与订阅不一致')
    return use({ path, local, registry })
  })
}

export async function withSubscription<T>(pin: Installation, use: (archive: Archive, release: Pick<Release, 'id' | 'archiveHash' | 'size'>, confirm: Client['confirm']) => Promise<T>) {
  if (!pin.registry)
    throw new Error('此项目没有注册中心来源，请使用本地原包')
  const api = await client()
  if (api.origin !== pin.registry.origin)
    throw new Error('当前登录服务与原安装来源不同，请核对账号与可信服务')
  const { author } = pin.registry
  const key = [author, pin.name, pin.version].map(encodeURIComponent).join('/')
  const release: Release & { subscribed: boolean } = await api.json(`subscriptions/${key}`)
  verifyRelease(release)
  if (release.subscribed !== true || release.state !== 'published' || release.author !== author
    || release.name !== pin.name || release.version !== pin.version || release.digest !== pin.digest) {
    throw new Error('订阅与项目固定的来源、版本或摘要不一致，已停止恢复')
  }
  const { id, archiveHash, size } = release
  return withArchive(api, release, archive => use(archive, { id, archiveHash, size }, api.confirm))
}
