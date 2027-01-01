import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { connect, cursor } from './mcp-client'

const home = await mkdtemp(join(tmpdir(), 'runwove-provider-'))
const bin = resolve('packages/cli/bin/runwove.mjs')
const env = { ...process.env, RUNWOVE_HOME: home }
const key = `test-${randomUUID()}`
const alias = 'speech.synthesize'
const preload = join(home, 'transport.mjs')
const sent = join(home, 'sent')
const script = '试音内容'

// Block outbound fetch entirely in the test server. The production CLI does
// not expose a URL override, test flag or key parameter.
await writeFile(preload, `
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
globalThis.fetch = async (url, init) => {
  assert.equal(url, 'https://api.minimax.cn/v1/t2a_v2')
  assert.equal(init.redirect, 'error')
  assert.match(init.headers.Authorization, /^Bearer test-/)
  assert.equal(JSON.parse(init.body).text, '${script}')
  await writeFile(${JSON.stringify(sent)}, 'sent', { flag: 'wx' })
  const frame = {
    base_resp: { status_code: 0 },
    data: {status: 2, audio: '0000'.repeat(32000), subtitles: [
      { timestamped_words: [{ word: '${script}', time_begin: 0, time_end: 1000 }] }
    ]},
    extra_info: { usage_characters: 8 }
  }
  return new Response('data: ' + JSON.stringify(frame) + '\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } })
}
`)
const server = spawn(process.execPath, [
  '--import',
  pathToFileURL(preload).href,
  bin,
  '--json',
], {
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
})

function cli(...args: string[]) {
  const text = execFileSync(process.execPath, [bin, ...args, '--json'], { env, encoding: 'utf8' })
  assert.ok(!text.includes(key))
  return JSON.parse(text)
}

try {
  const lines = createInterface({ input: server.stdout })
  const first = await lines[Symbol.asyncIterator]().next()
  assert.ok(!first.done)
  const { url } = JSON.parse(first.value)
  const { client, call } = await connect(home, '--source', resolve('examples/video-production'))
  try {
    const { digest } = await call('workflow_install', { planId: (await call('workflow_prepare')).planId })
    const started = await call('workflow_run', {
      ref: 'video-production@1.2.0',
      title: '服务连接测试',
      digest,
      inputs: { topic: '试音' },
      config: { voiceId: 'activated-test' },
    })
    const { projectId } = started
    await writeFile(join(String(started.root), 'script.md'), script)
    const submitted = await call('workflow_submit', {
      ...cursor(started),
      id: 'script',
      path: 'script.md',
    })
    const accepted = await call('workflow_review', {
      ...cursor(submitted),
      id: 'script',
      artifactRevision: (submitted.pending as { revision: number }).revision,
      decision: 'approve',
    })
    const waiting = await call('workflow_stage', {
      ...cursor(accepted),
      stage: 'narration',
    })
    assert.equal(waiting.status, 'waiting_user')
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath() })
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(8000)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const errors: string[] = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('response', async (response) => {
        if (response.url().includes('/api/')) {
          const content = await response.text().catch(() => '')
          if (!response.ok() || content.includes(key))
            errors.push(String(response.status()))
        }
      })
      await page.goto(url)
      await page.getByRole('heading', { name: '服务连接' }).waitFor()
      if (process.platform === 'linux')
        await page.getByLabel('凭据存储').selectOption('keyutils')
      await page.getByLabel('MiniMax API Key').fill(key)
      await button('保存到本机').click()
      await page.getByText('本机可用').waitFor()
      assert.equal(await page.getByLabel('MiniMax API Key').inputValue(), '')
      assert.equal(cli('provider', 'list').connections[0].available, true)
      if (process.env.RUNWOVE_SCREENSHOT)
        await page.screenshot({ path: process.env.RUNWOVE_SCREENSHOT })
      await page.setViewportSize({ width: 390, height: 844 })
      assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
      await page.setViewportSize({ width: 1280, height: 900 })
      await button('服务连接测试').click()
      await page.getByRole('button', { name: /查看授权/ }).click()
      await button('授权当前项目').click()
      await page.getByLabel('单行试音原文').fill(script)
      const state = await call('workflow_status', { projectId })
      assert.equal(state.status, 'waiting_host')
      assert.ok(!JSON.stringify(state).includes(key))
      await button('预览试音与费用').click()
      const confirm = button('确认发送原文并付费试音')
      await confirm.waitFor()
      assert.ok(await confirm.isDisabled())
      assert.ok(!(await readdir(home)).includes('sent'))
      if (process.env.RUNWOVE_SAMPLE_SCREENSHOT)
        await page.screenshot({ path: process.env.RUNWOVE_SAMPLE_SCREENSHOT })
      await page.getByRole('checkbox').check()
      await confirm.click()
      await page.locator('audio').waitFor()
      const result = cli('status', '--project', started.root as string)
      assert.equal(result.pending.id, 'voicePreview')
      assert.equal(await readFile(sent, 'utf8'), 'sent')
      await button('确认通过').click()
      await page.getByRole('button', { name: /撤销本项目授权/ }).click()
      await page.getByRole('button', { name: /查看授权/ }).waitFor()
      const revoked = await call('workflow_status', { projectId })
      assert.equal(revoked.status, 'waiting_user')
      assert.ok(!(alias in (revoked.bindings as object)))
      await button('管理服务连接').click()
      await button('移除连接').click()
      await button('确认删除').click()
      await page.getByText(/还没有连接/).waitFor()
      assert.deepEqual(cli('provider', 'list').connections, [])
      const setup = spawn(process.execPath, [
        bin,
        'provider',
        'add',
        'minimax',
        '--json',
        '--no-open',
      ], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const closed = once(setup, 'close')
      let diagnostics = ''
      setup.stderr.on('data', (data) => {
        diagnostics += data
      })
      try {
        const stream = createInterface({ input: setup.stdout })[Symbol.asyncIterator]()
        const first = await stream.next()
        assert.ok(!first.done)
        await page.goto(JSON.parse(first.value).url)
        if (process.platform === 'linux')
          await page.getByLabel('凭据存储').selectOption('keyutils')
        await page.getByLabel('MiniMax API Key').fill(key)
        await button('保存到本机').click()
        await page.getByText('连接已保存到本机').waitFor()
        assert.equal(await page.evaluate('sessionStorage.getItem("local-token")'), null)
        const receipt = await stream.next()
        assert.ok(!receipt.done && !receipt.value.includes(key))
        assert.equal((await closed)[0], 0)
        assert.ok(!diagnostics.includes(key))
        const [connection] = cli('provider', 'list').connections
        assert.equal(connection.grants, 0)
        assert.ok(connection.available)
        assert.deepEqual(JSON.parse(receipt.value), { status: 'connected', connectionId: connection.id })
      }
      finally {
        setup.kill()
      }
      assert.deepEqual(errors, [])
      for (const file of await readdir(home, { recursive: true, withFileTypes: true })) {
        if (file.isFile())
          assert.ok(!(await readFile(join(file.parentPath, file.name))).includes(key))
      }
      console.log('System keyring, scoped grant, mocked speech, review, revocation and secret checks passed.')
    }
    finally {
      await browser.close()
    }
  }
  finally {
    await client.close()
    // Remove any temporary credential even if a browser assertion failed.
    const headers = { authorization: `Bearer ${new URL(url).hash.slice(1)}` }
    const endpoint = new URL('/api/providers', url)
    const result = await fetch(endpoint, { headers })
    const data = await result.json() as { connections: { id: string }[] }
    for (const item of data.connections)
      await fetch(`${endpoint}/${item.id}`, { method: 'DELETE', headers })
  }
}
finally {
  server.kill()
  await rm(home, { recursive: true, force: true })
}
