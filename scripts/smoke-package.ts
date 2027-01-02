import type { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { skillFiles } from '../packages/cli/src/setup'
import { execute, packPublic, pnpm } from './packages'

const root = await mkdtemp(join(tmpdir(), 'runwove-dlx-'))
const packages = new Map<string, string>()
const archives = new Map<string, Buffer>()
const downloaded = new Set<string>()
const token = randomBytes(32).toString('hex')
const subscription = {
  id: randomUUID(),
  name: 'video-production',
  title: '视频制作',
  author: 'studio',
  version: '1.2.0',
  digest: 'a'.repeat(64),
  state: 'published',
  created: Date.now(),
}

// Keep unpublished packages local. Only redirect third-party package reads to npm.
const registry = createServer((req, res) => {
  const path = req.url?.slice(1).replace(/%2F/gi, '/') ?? ''
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return res.writeHead(405).end()
  const lookup = `v1/subscriptions?offset=0&match=${encodeURIComponent(subscription.title)}`
  if ((path === 'v1/subscriptions?offset=0' || path === lookup) && req.headers.authorization === `Bearer ${token}`) {
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      match: path === lookup
        ? subscription.title
        : undefined,
      items: [subscription],
      nextOffset: null,
    }))
  }
  if (packages.has(path))
    return res.writeHead(200, { 'content-type': 'application/json' }).end(packages.get(path))
  if (archives.has(path)) {
    downloaded.add(path)
    return res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(archives.get(path))
  }
  if (/^(?:@[\w.-]+\/)?[\w.-]+(?:\/-\/[\w.-]+\.tgz)?$/.test(path) && !path.startsWith('@runwove/') && !path.startsWith('runwove'))
    return res.writeHead(302, { location: `https://registry.npmjs.org${req.url}` }).end()
  res.writeHead(404).end()
})

async function exercise(url: URL) {
  const html = await (await fetch(url.origin)).text()
  const assets = Array.from(html.matchAll(/"(\/assets\/[^"]+)"/g), m => m[1]!)
  assert.ok(assets.length >= 2)
  for (const asset of assets)
    assert.ok((await fetch(url.origin + asset)).ok)
  async function post(path: string) {
    const response = await fetch(url.origin + path, {
      method: 'POST',
      headers: { authorization: `Bearer ${url.hash.slice(1)}` },
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const plan = await post('/api/import/example') as { files: string[], planId: string, workflow: object }
  assert.deepEqual(plan.files, ['WORKFLOW.md', 'runwove.yaml', 'skills/writing/SKILL.md'])
  await post(`/api/install/${plan.planId}`)
  return plan.workflow
}

try {
  const packs = await packPublic(root, process.env.RUNWOVE_RELEASE_TAG)
  const cli = packs.find(pack => pack.manifest.name === 'runwove')!.manifest
  const channel = cli.version.includes('-')
    ? 'next'
    : 'latest'
  const spec = channel === 'next'
    ? 'runwove@next'
    : 'runwove'
  registry.listen(0, '127.0.0.1')
  await once(registry, 'listening')
  const address = registry.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  for (const { filename, manifest } of packs) {
    const data = await readFile(join(root, filename))
    const { name, version } = manifest
    const dist = { tarball: `${base}/${filename}`, integrity: `sha512-${createHash('sha512').update(data).digest('base64')}` }
    archives.set(filename, data)
    packages.set(name, JSON.stringify({
      name,
      'dist-tags': { [channel]: version },
      'time': { [version]: '2020-01-01T00:00:00Z' },
      'versions': {
        [version]: { ...manifest, dist },
      },
    }))
  }

  const cwd = join(root, 'empty')
  await mkdir(cwd)
  const env = { HOME: root, CI: 'true', PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }
  const dlx = [`--registry=${base}/`, 'dlx', spec]
  const server = spawn(pnpm, [...dlx, '--json'], {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(server, 'close')
  const stop = () => {
    if (server.pid && server.exitCode === null && server.signalCode === null)
      process.kill(-server.pid, 'SIGTERM')
  }
  const timer = setTimeout(stop, 180000)
  try {
    const lines = createInterface({ input: server.stdout })
    const first = await lines[Symbol.asyncIterator]().next()
    assert.ok(!first.done, 'pnpm dlx exited before starting the local workbench')
    assert.deepEqual(downloaded, new Set(archives.keys()))
    const setup = await execute(pnpm, [...dlx, 'setup', '--json'], { cwd, env, timeout: 30000 })
    const target = join(root, '.agents/skills/runwove')
    assert.equal(JSON.parse(setup.stdout).status, 'installed')
    await skillFiles(target)
    const launcher = join(target, 'scripts/runwove.mjs')
    const ready = await execute(process.execPath, [launcher, 'setup', '--json'], { cwd, env })
    assert.equal(JSON.parse(ready.stdout).status, 'ready')
    const version = await execute(process.execPath, [launcher, '--version'], { cwd, env })
    assert.equal(version.stdout.trim(), cli.version)
    const session = join(root, 'test-session.json')
    await writeFile(session, JSON.stringify({ origin: base, token }), { mode: 0o600 })
    const list = await execute(process.execPath, [launcher, 'subscriptions', '--json'], {
      cwd,
      env: { ...env, RUNWOVE_REGISTRY_SESSION: session },
    })
    assert.deepEqual(JSON.parse(list.stdout), {
      origin: base,
      items: [subscription],
      nextOffset: null,
    })
    const matches = await execute(process.execPath, [
      launcher,
      'subscriptions',
      '--match',
      subscription.title,
      '--json',
    ], {
      cwd,
      env: { ...env, RUNWOVE_REGISTRY_SESSION: session },
    })
    assert.deepEqual(JSON.parse(matches.stdout), {
      origin: base,
      match: subscription.title,
      items: [
        { ...subscription, link: `${base}/v1/releases/${subscription.id}` },
      ],
      nextOffset: null,
    })
    const result = await execute(pnpm, [
      ...dlx,
      'install',
      'builtin:video-production',
      '--json',
    ], { cwd, env, timeout: 30000 })
    const preview = JSON.parse(result.stdout)
    assert.equal(preview.workflow.name, 'video-production')
    assert.equal(preview.installed, false)
    assert.equal(preview.scriptsExecuted, false)
    const pin = await exercise(new URL(JSON.parse(first.value).url))
    assert.deepEqual(preview.workflow, pin)
    const { stdout } = await execute(pnpm, [...dlx, 'list', '--json'], { cwd, env, timeout: 30000 })
    const expected = [
      { ...pin, ref: 'video-production@1.2.0~local', title: '视频制作' },
    ]
    assert.deepEqual(JSON.parse(stdout), expected)
    const client = new Client({ name: 'runwove-package', version: '1.0.0' })
    try {
      await client.connect(new StdioClientTransport({
        command: pnpm,
        args: [...dlx, 'mcp'],
        cwd,
        env,
      }))
      const result = await client.callTool({ name: 'workflow_search', arguments: {} })
      assert.ok(!result.isError)
      const data = result.structuredContent
      assert.ok(data && typeof data === 'object' && 'workflows' in data)
      assert.deepEqual(data.workflows, expected)
    }
    finally {
      await client.close()
    }
    console.log(`pnpm dlx ${spec} · ${cli.version} · skill, subscriptions, web assets, example import, CLI and MCP lookup passed`)
  }
  finally {
    clearTimeout(timer)
    stop()
    await closed
  }
}
finally {
  registry.close()
  registry.closeAllConnections()
  await rm(root, { force: true, recursive: true })
}
