import { Buffer } from 'node:buffer'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFile, cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPackage, initWorkflow, inspectPublication, listWorkflows, loadWorkflow, packWorkflow } from '@runwove/runtime-local'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { accessRelease, catalog, checkPublication, compare, publish, submission, submissions, subscriptions, updates } from '../packages/cli/src/registry'

const origin = 'https://registry.test'
const id = randomUUID()
const token = randomBytes(32).toString('hex')
let root: string
let source: string
let file: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'registry-test-'))
  file = join(root, 'session.json')
  source = join(root, 'article')
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  vi.stubEnv('RUNWOVE_REGISTRY_SESSION', file)
  await writeFile(file, JSON.stringify({ origin, token }), { mode: 0o600 })
  await initWorkflow(source)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('measures the actual upload without a session, a network request or a persistent archive', async () => {
  await rm(file)
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  vi.stubEnv('TMPDIR', root)
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  await writeFile(join(source, 'final.mp4'), 'unrelated local output')
  const result = await checkPublication(source)
  expect(result.ready).toBe(true)
  expect(result.files).toEqual(['WORKFLOW.md', 'runwove.yaml'])
  expect(result).not.toHaveProperty('planId')
  expect(result).not.toHaveProperty('origin')
  expect(await readdir(root)).toEqual(['article'])
  const zip = join(root, 'release.zip')
  await packWorkflow(source, zip, result.digest)
  expect(result.zipBytes).toBe((await stat(zip)).size)
  await expect(publish(source)).rejects.toThrow('会话')
  expect(send).not.toHaveBeenCalled()
})

it('reports publication fields and paths together without disclosing suspected credentials', async () => {
  const path = join(source, 'runwove.yaml')
  const template = await readFile(path, 'utf8')
  const missing = await checkPublication(source)
  expect(missing.findings.map(item => item.field)).toEqual(['author', 'license'])
  await writeFile(path, template.replace('0.1.0', 'v0.1.0'))
  await appendFile(path, 'author: "@alice"\nlicense: MIT\nresources:\n  reference: 100%.txt\n')
  await writeFile(join(source, '100%.txt'), 'reference')
  expect((await checkPackage(source)).ready).toBe(true)
  const secret = 'synthetic_credential_never_print'
  await appendFile(join(source, '100%.txt'), `\napi_key=${secret}`)
  const report = await checkPublication(source)
  expect(report.ready).toBe(false)
  expect(report.zipBytes).toBeNull()
  expect(report.findings).toMatchObject([
    { code: 'credential', path: '100%.txt', line: 2 },
    { code: 'metadata', field: 'author' },
    { code: 'metadata', field: 'version' },
    { code: 'registry_path', path: '100%.txt' },
  ])
  expect(JSON.stringify(report)).not.toContain(secret)
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(publish(source, undefined, true)).rejects.toThrow('publish --check')
  expect(send).not.toHaveBeenCalled()
})

it('distinguishes compressed, expanded and file count limits', async () => {
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const readme = join(source, 'README.md')
  await writeFile(readme, randomBytes(2 * 1024 * 1024))
  const compressed = await checkPublication(source)
  expect(compressed.ready).toBe(false)
  expect(compressed.zipBytes).toBeGreaterThan(2 * 1024 * 1024)
  expect(compressed.findings).toMatchObject([
    { code: 'registry_limit', path: 'workflow.zip' },
  ])
  await writeFile(readme, Buffer.alloc(4 * 1024 * 1024))
  const expanded = await checkPublication(source)
  expect(expanded.zipBytes).toBeNull()
  expect(expanded.findings[0]?.message).toContain('4 MiB')
  await rm(readme)
  const files = Array.from({ length: 127 }, (_, i) => `part${i}.txt`)
  await Promise.all(files.map(path => writeFile(join(source, path), '')))
  await appendFile(join(source, 'runwove.yaml'), `resources:\n${files.map((path, i) => `  p${i}: ${path}`).join('\n')}\n`)
  const count = await checkPublication(source)
  expect(count.zipBytes).toBeNull()
  expect(count.findings[0]?.message).toContain('128')
})

it('stops before upload on missing metadata, changed source or changed identity', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(publish(source)).rejects.toThrow('license')
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const plan = await publish(source)
  if (!('planId' in plan))
    throw new Error('missing plan')
  expect(JSON.stringify(plan)).not.toContain(token)
  await writeFile(file, JSON.stringify({
    origin,
    token: randomBytes(32).toString('hex'),
  }))
  await expect(publish(source, plan.planId)).rejects.toThrow('重新预览')
  await writeFile(file, JSON.stringify({ origin, token }))
  await appendFile(join(source, 'WORKFLOW.md'), '\n修改后的阶段说明')
  await expect(publish(source, plan.planId)).rejects.toThrow('重新预览')
  expect(send).not.toHaveBeenCalled()
})

it('shows locked modules offline and checks the author before sending any ZIP', async () => {
  const dir = join(root, 'deps')
  await cp('test/fixtures/registry', dir, { recursive: true })
  await appendFile(join(dir, 'runwove.yaml'), '\nauthor: alice\nlicense: MIT\ntitle: Test\ndescription: Test\n')
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const plan = await publish(dir)
  if (!('planId' in plan))
    throw new Error('missing plan')
  expect(plan.packages).toMatchObject({
    stage: 'render',
    lockfile: 'pnpm-lock.yaml',
    modules: ['is-number@6.0.0', 'is-odd@3.0.1'],
  })
  expect(send).not.toHaveBeenCalled()
  for (const account of [
    { role: 'author', handle: 'bob' },
    { role: 'reader', handle: 'alice' },
  ]) {
    send.mockResolvedValueOnce(Response.json(account))
    await expect(publish(dir, plan.planId)).rejects.toThrow('未上传')
  }
  expect(send).toHaveBeenCalledTimes(2)
  for (const [url, options] of send.mock.calls) {
    expect(url).toBe(`${origin}/v1/me`)
    expect(options).toMatchObject({ method: 'GET', body: undefined })
  }
})

it('compares locally and binds approval to the checked stable release', async () => {
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const { manifest, report, fileHashes } = await inspectPublication(source)
  const base = {
    id,
    version: manifest.version,
    digest: report.digest,
    manifest,
    files: report.files,
    fileHashes,
  }
  const target = { author: 'alice', name: manifest.name }
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await writeFile(join(source, 'runwove.yaml'), JSON.stringify({
    ...manifest,
    version: '0.2.0',
    license: 'ISC',
    permissions: {
      filesystem: {
        read: ['user-selected'],
      },
    },
  }))
  await writeFile(join(source, 'README.md'), 'private draft')
  send.mockResolvedValueOnce(Response.json({ ...target, base }))
  const plan = await publish(source, undefined, true)
  if (!('planId' in plan))
    throw new Error('missing plan')
  expect(plan.comparison).toEqual({
    from: { id, version: '0.1.0', digest: report.digest },
    changedSections: ['license'],
    permissions: {
      added: ['read:user-selected'],
      removed: ['read:project', 'write:project'],
    },
    files: {
      added: ['README.md'],
      removed: [],
      modified: ['runwove.yaml'],
      unknown: [],
    },
  })
  await expect(publish(source, plan.planId)).rejects.toThrow('重新预览')
  send.mockResolvedValueOnce(Response.json({ ...target, base: null }))
  await expect(publish(source, plan.planId, true)).rejects.toThrow('重新预览')
  send.mockResolvedValueOnce(Response.json({
    ...target,
    base: { ...base, fileHashes: null },
  }))
  expect(await publish(source, undefined, true)).toHaveProperty('comparison.files.unknown', report.files)
  for (const change of [
    { author: 'bob' },
    { name: 'other' },
    {
      base: {
        ...base,
        digest: '0'.repeat(64),
      },
    },
    {
      base: { ...base, fileHashes: [] },
    },
    {
      base: {
        ...base,
        manifest: { ...manifest, author: 'bob' },
      },
    },
    {
      base: {
        ...base,
        files: ['../unsafe', 'runwove.yaml'],
        fileHashes: null,
      },
    },
  ]) {
    send.mockResolvedValueOnce(Response.json({
      ...target,
      base,
      ...change,
    }))
    await expect(publish(source, undefined, true)).rejects.toThrow(/核对|对照版本无效/)
  }
  for (const [url, options] of send.mock.calls) {
    expect(url).toBe(`${origin}/v1/submissions/baseline?name=article`)
    expect(options).toMatchObject({ method: 'GET', body: undefined })
    expect(JSON.stringify(options)).not.toContain(root)
  }
})

it('keeps credentials bound to the configured service', async () => {
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(accessRelease('subscribe', `https://other.test/v1/releases/${id}`)).rejects.toThrow('版本链接')
  await expect(accessRelease('subscribe', `https://other.test/workflows/${id}`)).rejects.toThrow('版本链接')
  await expect(accessRelease('subscribe', `cloud:${id}/archive`)).rejects.toThrow('版本链接')
  for (const link of [
    `https://other.test/workflows/${id}`,
    `${origin}/workflows/${id}?next=other`,
    `${origin}/workflows/${id}#fragment`,
    `${origin}/v1/releases/${id}/archive`,
  ]) {
    await expect(accessRelease('install', link)).rejects.toThrow('版本链接')
  }
  await writeFile(file, JSON.stringify({ origin: 'http://remote.test', token }))
  await expect(subscriptions()).rejects.toThrow('会话无效')
  await writeFile(file, `bad session ${token}`)
  await expect(subscriptions()).rejects.toThrow('会话无效')
  expect(send).not.toHaveBeenCalled()
})

it('keeps subscription approval pinned when the recommended release changes', async () => {
  const digest = 'a'.repeat(64)
  const manifest = { author: 'alice', name: 'article', version: '1.0.0' }
  const release = {
    ...manifest,
    id,
    manifest,
    state: 'published',
    size: 42,
    archiveHash: 'c'.repeat(64),
    digest,
  }
  const pin = {
    id: randomUUID(),
    version: '1.1.0',
    digest: 'b'.repeat(64),
  }
  const ref = `cloud:${id}`
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  send.mockResolvedValueOnce(Response.json(release))
  const original = await accessRelease('subscribe', ref)
  if (!('planId' in original))
    throw new Error('missing plan')
  expect(original).toHaveProperty('recommended', undefined)
  send.mockResolvedValueOnce(Response.json({
    ...release,
    recommended: { ...pin, link: 'https://other.test/', private: token },
  }))
  const preview = await accessRelease('subscribe', ref)
  expect(preview).toMatchObject({ id, digest, planId: original.planId })
  expect(preview).toHaveProperty('recommended', { ...pin, link: `${origin}/v1/releases/${pin.id}` })
  for (const change of [
    { version: '1.2.0-rc.1' },
    { id: '../wrong' },
    { id },
    { digest: 'broken' },
  ]) {
    send.mockResolvedValueOnce(Response.json({
      ...release,
      recommended: {
        ...pin,
        ...change,
      },
    }))
    expect(await accessRelease('subscribe', ref)).toEqual(original)
  }
  send.mockResolvedValueOnce(Response.json({ ...release, recommended: null }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  expect(await accessRelease('subscribe', ref, original.planId)).toMatchObject({ id, digest, subscribed: true })
  for (const [url, options] of send.mock.calls.slice(0, -1)) {
    expect(url).toBe(`${origin}/v1/releases/${id}`)
    expect(options.method).toBe('GET')
  }
  expect(send).toHaveBeenLastCalledWith(`${origin}/v1/subscriptions/${id}`, expect.objectContaining({ method: 'PUT' }))
})

it('checks archive bytes and content, then asks for separate install approval', async () => {
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const { manifest } = await loadWorkflow(source)
  const plan = await publish(source)
  if (!('planId' in plan))
    throw new Error('missing plan')
  const release = {
    id,
    manifest,
    files: plan.files,
    name: manifest.name,
    author: manifest.author,
    version: manifest.version,
    state: 'pending',
    digest: plan.digest,
    size: 0,
    archiveHash: '',
  }
  let bytes = Buffer.alloc(0)
  let subscribed: boolean | undefined = false
  let revision = '1'.repeat(32)
  let downloads = 0
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error')
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${token}`)
    if (url === `${origin}/v1/me`)
      return Response.json({ role: 'author', handle: 'alice' })
    if (url === `${origin}/v1/submissions`) {
      expect(new Headers(init.headers).get('X-Runwove-Digest')).toBe(plan.digest)
      bytes = Buffer.from(init.body as Uint8Array)
      release.archiveHash = createHash('sha256').update(bytes).digest('hex')
      release.size = bytes.length
      return Response.json(release, { status: 201 })
    }
    if (url === `${origin}/v1/releases/${id}`) {
      return Response.json({
        ...release,
        subscribed,
        subscriptionRevision: subscribed ? revision : undefined,
      })
    }
    if (url === `${origin}/v1/subscriptions/${id}` && init.method === 'PUT') {
      expect(new Headers(init.headers).get('X-Runwove-Digest')).toBe(release.digest)
      subscribed = true
      return new Response(null, { status: 204 })
    }
    if (url === `${origin}/v1/releases/${id}/archive`) {
      downloads++
      if (subscribed)
        return new Response(bytes)
    }
    return new Response(null, { status: 403 })
  })
  const receipt = await publish(source, plan.planId)
  if (!('link' in receipt))
    throw new Error('missing link')
  await expect(accessRelease('subscribe', receipt.link)).rejects.toThrow('尚未发布')
  release.state = 'published'
  const sub = await accessRelease('subscribe', receipt.link)
  expect(await accessRelease('subscribe', `${origin}/workflows/${id}`)).toEqual(sub)
  if (!('planId' in sub))
    throw new Error('missing subscription preview')
  expect(subscribed).toBe(false)
  const ref = `cloud:${id}`
  const web = `${origin}/workflows/${id}`
  await expect(accessRelease('install', web)).rejects.toThrow('subscribe')
  subscribed = undefined
  await expect(accessRelease('install', ref)).rejects.toThrow('无法核对订阅状态')
  expect(downloads).toBe(0)
  await accessRelease('subscribe', ref, sub.planId)
  const original = release.archiveHash
  release.archiveHash = '0'.repeat(64)
  await expect(accessRelease('install', ref)).rejects.toThrow('下载包')
  release.archiveHash = original
  release.digest = '0'.repeat(64)
  await expect(accessRelease('install', ref)).rejects.toThrow('摘要')
  release.digest = plan.digest
  expect(await accessRelease('install', receipt.link)).toMatchObject({ source: receipt.link, digest: plan.digest })
  const install = await accessRelease('install', web)
  expect(install).toMatchObject({ source: web, digest: plan.digest })
  if (!('planId' in install))
    throw new Error('missing installation preview')
  await expect(accessRelease('install', ref, sub.planId)).rejects.toThrow('重新预览')
  await expect(accessRelease('install', ref, install.planId)).rejects.toThrow('重新预览')
  revision = '2'.repeat(32)
  await expect(accessRelease('install', web, install.planId)).rejects.toThrow('重新预览')
  expect(await listWorkflows()).toEqual([])
  const current = await accessRelease('install', web)
  if (!('planId' in current))
    throw new Error('missing renewed installation preview')
  const result = await accessRelease('install', web, current.planId)
  expect(result).toMatchObject({
    digest: plan.digest,
    version: manifest.version,
    registry: { origin, author: 'alice' },
  })
  expect(await listWorkflows()).toMatchObject([
    {
      digest: plan.digest,
      registry: { origin, author: 'alice' },
    },
  ])
})

it('binds read-only update comparisons to the service and both selected versions', async () => {
  const from = {
    id,
    version: '0.9.0',
    digest: 'a'.repeat(64),
  }
  const to = {
    id: randomUUID(),
    version: '0.10.0',
    digest: 'b'.repeat(64),
  }
  const candidate = {
    author: 'alice',
    name: 'article',
    from,
    to,
  }
  const changes = {
    ...candidate,
    permissions: {
      added: ['read:user-selected'],
      removed: [],
    },
    files: {
      added: [],
      removed: [],
      modified: ['runwove.yaml'],
      unknown: [],
    },
    sections: [
      { key: 'license', before: 'MIT', after: 'Apache-2.0' },
    ],
  }
  const send = vi.fn().mockImplementationOnce(() => Response.json({
    items: [candidate],
    nextOffset: null,
  })).mockImplementationOnce(() => Response.json(changes)).mockImplementationOnce(() => Response.json({
    ...changes,
    to: {
      ...to,
      id: randomUUID(),
    },
  })).mockImplementationOnce(() => Response.json({ ...changes, permissions: {} })).mockImplementationOnce(() => Response.json({
    items: [
      {
        ...candidate,
        to: { ...to, digest: 'invalid' },
      },
    ],
    nextOffset: null,
  }))
  vi.stubGlobal('fetch', send)
  const base = `cloud:${id}`
  const target = `${origin}/workflows/${to.id}`
  await expect(updates('-1')).rejects.toThrow('分页')
  await expect(compare(base, base)).rejects.toThrow('不同')
  await expect(compare(base, `https://other.test/workflows/${to.id}`)).rejects.toThrow('版本链接')
  expect(send).not.toHaveBeenCalled()
  expect(await updates('20')).toEqual({
    origin,
    items: [candidate],
    nextOffset: null,
  })
  expect(await compare(base, target)).toEqual({ origin, ...changes })
  expect(send.mock.calls[0]?.[0]).toBe(`${origin}/v1/updates?offset=20`)
  expect(send.mock.calls[1]?.[0]).toBe(`${origin}/v1/updates/${id}/${to.id}`)
  await expect(compare(base, target)).rejects.toThrow('对比无效')
  await expect(compare(base, target)).rejects.toThrow('对比无效')
  await expect(updates()).rejects.toThrow('列表无效')
  for (const [, init] of send.mock.calls)
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
})

it('discovers fixed versions without subscribing or trusting external links', async () => {
  const title = '短文 + 资料 & 100%_#'
  const item = {
    id,
    title,
    author: 'alice',
    name: 'article',
    version: '0.1.0',
    digest: 'a'.repeat(64),
    state: 'published',
    created: 1,
    isRecommended: true,
    link: 'https://other.test/',
  }
  const other = {
    ...item,
    id: randomUUID(),
    author: 'bob',
  }
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await expect(catalog('0', title, '../alice')).rejects.toThrow('作者账号名')
  await expect(catalog('0', ' ')).rejects.toThrow('有效')
  await expect(catalog('-1')).rejects.toThrow('分页')
  expect(send).not.toHaveBeenCalled()

  send.mockResolvedValueOnce(Response.json({
    items: [other, item],
    match: title,
    nextOffset: null,
  }))
  const results = await catalog('20', title)
  expect(results.items.map(entry => entry.author)).toEqual(['bob', 'alice'])
  expect(results.items[1]).toEqual({ ...item, link: `${origin}/workflows/${id}` })
  send.mockResolvedValueOnce(Response.json({
    items: [item],
    match: 'article@0.1.0',
    nextOffset: null,
  }))
  expect(await catalog('0', 'article@0.1.0', 'alice')).toMatchObject({
    items: [results.items[1]],
  })
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    `${origin}/v1/releases?offset=20&${new URLSearchParams({ match: title })}`,
    `${origin}/v1/authors/alice?offset=0&match=article%400.1.0`,
  ])
  for (const [, init] of send.mock.calls)
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', body: undefined })

  send.mockResolvedValueOnce(Response.json({ items: [], nextOffset: null }))
  await expect(catalog('0', title)).rejects.toThrow('未确认查找词')
  for (const wrong of [
    other,
    { ...item, title: '其他标题' },
    { ...item, state: 'pending' },
    { ...item, state: 'revoked' },
    { ...item, isRecommended: 'true' },
    { ...item, digest: 'invalid' },
  ]) {
    send.mockResolvedValueOnce(Response.json({
      items: [wrong],
      match: title,
      nextOffset: null,
    }))
    await expect(catalog('0', title, 'alice')).rejects.toThrow('注册中心')
  }
  send.mockResolvedValueOnce(Response.json({
    items: [
      { ...item, state: 'rejected' },
    ],
    nextOffset: null,
  }))
  await expect(catalog()).rejects.toThrow('不匹配')
})

it('reads author submissions without sending files or accepting other origins or substituted reviews', async () => {
  const item = {
    id,
    author: 'alice',
    name: 'article',
    title: '主题短文',
    version: '0.1.0',
    digest: 'a'.repeat(64),
    created: 1,
    state: 'rejected',
  }
  const feedback = {
    ...item,
    reviewed: 2,
    revoked: null,
    reason: '请补充说明。',
  }
  const link = `${origin}/v1/releases/${id}`
  const send = vi.fn().mockResolvedValueOnce(Response.json({
    items: [
      { ...item, reason: 'private', link: 'https://other.test' },
    ],
    nextOffset: null,
  })).mockResolvedValueOnce(Response.json({
    ...feedback,
    reviewer: 'editor',
    manifest: {},
    token,
  }))
  vi.stubGlobal('fetch', send)
  await expect(submissions('../reviews')).rejects.toThrow('分页')
  await expect(submission(`https://other.test/workflows/${id}`)).rejects.toThrow('版本链接')
  await expect(submission(`cloud:${id}/archive`)).rejects.toThrow('版本链接')
  expect(send).not.toHaveBeenCalled()
  expect(await submissions('20')).toEqual({
    origin,
    items: [
      { ...item, link },
    ],
    nextOffset: null,
  })
  expect(await submission(link)).toEqual({ origin, ...feedback, link })
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    `${origin}/v1/submissions?offset=20`,
    `${origin}/v1/submissions/${id}`,
  ])
  for (const [, options] of send.mock.calls)
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', body: undefined })
  for (const change of [
    {
      id: randomUUID(),
    },
    { state: 'approved' },
    { state: 'published' },
    { reviewed: null },
    { revoked: 3 },
    {
      reason: 'x'.repeat(501),
    },
    {
      reason: { text: 'invalid' },
    },
  ]) {
    send.mockResolvedValueOnce(Response.json({
      ...feedback,
      ...change,
    }))
    await expect(submission(`cloud:${id}`)).rejects.toThrow('记录无效')
  }
  send.mockResolvedValueOnce(Response.json({
    ...feedback,
    state: 'revoked',
    revoked: 3,
    reason: null,
  }))
  expect(await submission(`${origin}/workflows/${id}`)).toMatchObject({ state: 'revoked', reason: null })
  const published = { ...feedback, state: 'published', reason: null }
  send.mockResolvedValueOnce(Response.json(published))
  expect(await submission(link)).not.toHaveProperty('distribution')
  const issue = { problem: 'missing', checked: 3 }
  const distribution = { subscriptions: 2, issue }
  const raw = {
    ...published,
    distribution: {
      ...distribution,
      readers: ['private'],
      issue: { ...issue, message: token },
    },
  }
  send.mockResolvedValueOnce(Response.json(raw))
  expect(await submission(link)).toEqual({
    ...published,
    origin,
    link,
    distribution,
  })
  send.mockResolvedValueOnce(Response.json({
    items: [
      raw,
      {
        ...published,
        id: randomUUID(),
        distribution: { subscriptions: 0, issue: null },
      },
    ],
    nextOffset: null,
  }))
  const page = await submissions()
  expect(page.items[0].distribution).toEqual(distribution)
  expect(page.items[1].distribution).toEqual({ subscriptions: 0, issue: null })
  for (const change of [
    { state: 'revoked', revoked: 3 },
    {
      distribution: { subscriptions: -1, issue: null },
    },
    {
      distribution: { subscriptions: 1.5, issue: null },
    },
    {
      distribution: {
        subscriptions: 0,
        issue: { problem: token, checked: 3 },
      },
    },
    {
      distribution: {
        subscriptions: 0,
        issue: { problem: 'size', checked: 0 },
      },
    },
  ]) {
    send.mockResolvedValueOnce(Response.json({
      ...raw,
      ...change,
    }))
    await expect(submission(link)).rejects.toThrow('分发统计无效')
  }
})

it('explains immutable publication conflicts without relaying server messages or retrying', async () => {
  await appendFile(join(source, 'runwove.yaml'), 'author: alice\nlicense: MIT\n')
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ role: 'author', handle: 'alice' }))
    .mockResolvedValueOnce(Response.json({ error: 'immutable_version', message: token }, { status: 409 }))
  vi.stubGlobal('fetch', send)
  const plan = await publish(source)
  if (!('planId' in plan))
    throw new Error('missing plan')
  await expect(publish(source, plan.planId)).rejects.toThrow(/submissions.*新版本号/)
  expect(send).toHaveBeenCalledTimes(2)
})

it('ties cancellation to one login and subscription and rejects stale confirmations', async () => {
  const release = {
    id,
    author: 'alice',
    name: 'article',
    version: '0.1.0',
    state: 'published',
    digest: 'a'.repeat(64),
    archiveHash: 'b'.repeat(64),
    size: 1024,
    manifest: { author: 'alice', name: 'article', version: '0.1.0' },
    subscribed: true,
    subscriptionRevision: '1'.repeat(32),
  }
  const remove = (allow?: string) => accessRelease('unsubscribe', `cloud:${id}`, allow)
  let deletions = 0
  let status = 409
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET') {
      expect(url).toBe(`${origin}/v1/releases/${id}`)
      return Response.json(release)
    }
    expect(url).toBe(`${origin}/v1/subscriptions/${id}`)
    expect(init.method).toBe('DELETE')
    expect(init.body).toBeUndefined()
    expect(new Headers(init.headers).get('X-Runwove-Subscription')).toBe(release.subscriptionRevision)
    deletions++
    return new Response(null, { status })
  })
  const plan = await remove()
  if (!('planId' in plan))
    throw new Error('missing cancellation preview')
  expect(plan).toMatchObject({
    operation: 'unsubscribe',
    id,
    origin,
    impact: expect.stringContaining('本机'),
  })
  expect(plan).not.toHaveProperty('subscriptionRevision')
  await writeFile(file, JSON.stringify({
    origin,
    token: randomBytes(32).toString('hex'),
  }))
  await expect(remove(plan.planId)).rejects.toThrow('重新预览')
  await writeFile(file, JSON.stringify({ origin, token }))
  release.subscriptionRevision = ''
  await expect(remove(plan.planId)).rejects.toThrow('核对订阅')
  release.subscriptionRevision = '2'.repeat(32)
  await expect(remove(plan.planId)).rejects.toThrow('重新预览')
  expect(deletions).toBe(0)
  const current = await remove()
  if (!('planId' in current))
    throw new Error('missing cancellation preview')
  await expect(remove(current.planId)).rejects.toThrow('订阅已变化')
  expect(deletions).toBe(1)
  status = 204
  expect(await remove(current.planId)).toMatchObject({ subscribed: false, id, digest: release.digest })
  release.subscribed = false
  await expect(remove(current.planId)).rejects.toThrow('未订阅')
  expect(deletions).toBe(2)
})
