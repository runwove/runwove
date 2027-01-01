import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

// xdg-open runs this entry point in the isolated test user's browser process.
// Only the browser sees the URL. No remote debugging endpoint or URL file.
async function interact(url: string) {
  const { hostname, pathname, hash } = new URL(url)
  assert.equal(hostname, '127.0.0.1')
  assert.ok(hash.length > 1)
  assert.ok(['/connection', '/view', '/approval'].includes(pathname))
  process.env.DISPLAY = process.env.TEST_DISPLAY
  const browser = await chromium.launch({ headless: false, executablePath: process.env.CHROME })
  try {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 768 },
    })
    page.setDefaultTimeout(10000)
    await page.goto(url)
    if (pathname === '/view') {
      await page.getByLabel('短片主题').fill('同一会话')
      await page.getByRole('button', { name: '保存并返回会话' }).click()
      await page.getByText('已保存到当前项目').waitFor()
    }
    else if (pathname === '/approval' && process.env.DECISION === 'reconcile') {
      await page.getByText('没有收到完整结果，服务商可能已计费。').waitFor()
      await page.getByText('未返回', { exact: true }).waitFor()
      assert.equal(await page.locator('blockquote').count(), 0)
      if (process.env.APPROVAL_SCREENSHOTS) {
        await page.screenshot({
          path: join(process.env.APPROVAL_SCREENSHOTS, 'runwove-receipt.png'),
          fullPage: true,
        })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
      await page.getByRole('button', { name: '已核对服务记录，解除等待' }).click()
      await page.getByText('已解除等待，未重发试音请求').waitFor()
    }
    else if (pathname === '/approval') {
      const sample = process.env.DECISION !== 'bind'
      const action = page.getByRole('button', {
        name: sample ? '确认发送原文并付费试音' : '授权当前项目',
      })
      await action.waitFor()
      if (sample) {
        assert.equal(await page.locator('blockquote').textContent(), '试音内容')
        assert.ok(await action.isDisabled())
        await page.getByRole('checkbox').check()
      }
      if (process.env.APPROVAL_SCREENSHOTS) {
        const name = sample ? 'runwove-confirm-sample.png' : 'runwove-confirm-grant.png'
        await page.screenshot({
          path: join(process.env.APPROVAL_SCREENSHOTS, name),
          fullPage: true,
        })
      }
      await page.setViewportSize({ width: 390, height: 844 })
      assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
      if (process.env.DECISION === 'cancel')
        await page.getByRole('button', { name: '取消' }).click()
      else
        await action.click()
      await page.getByRole('status').waitFor()
    }
    else if (process.env.DECISION === 'connect') {
      await page.getByLabel('MiniMax API Key').fill('test-placeholder')
      await page.getByRole('button', { name: '保存到本机' }).click()
      await page.getByText('连接已保存到本机').waitFor()
    }
    else {
      await page.getByLabel('MiniMax API Key').waitFor()
      assert.equal(await page.locator('nav').count(), 0)
      if (process.env.RUNWOVE_CONNECTION_SCREENSHOT)
        await page.screenshot({ path: process.env.RUNWOVE_CONNECTION_SCREENSHOT })
      await page.getByRole('button', { name: '取消' }).click()
      await page.getByText('已取消添加连接').waitFor()
    }
    assert.equal(new URL(page.url()).hash, '')
    assert.equal(await page.evaluate('sessionStorage.getItem("local-token")'), null)
  }
  finally {
    await browser.close()
  }
  await writeFile(join(process.env.HOME!, process.env.DECISION || pathname.slice(1)), 'done')
}

async function smoke() {
  assert.ok(process.platform === 'linux' && process.env.DISPLAY, 'Run under xvfb-run on Linux')
  const home = await mkdtemp(join(tmpdir(), 'runwove-desktop-'))
  const project = join(home, 'project')
  const bin = resolve('packages/cli/bin/runwove.mjs')
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    RUNWOVE_HOME: join(home, 'local'),
    DECISION: '',
    APPROVAL_SCREENSHOTS: process.env.RUNWOVE_APPROVAL_SCREENSHOTS,
    TEST_DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY,
    CHROME: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath(),
    BROWSER: join(home, 'browser'),
    RUNWOVE_CONNECTION_SCREENSHOT: process.env.RUNWOVE_CONNECTION_SCREENSHOT,
    TEST_NODE: process.execPath,
    TEST_DRIVER: import.meta.filename,
  }
  function cli(...args: string[]) {
    const text = execFileSync(process.execPath, [
      '--import',
      pathToFileURL(resolve('scripts/fixtures/desktop.mjs')).href,
      bin,
      ...args,
      '--json',
    ], { encoding: 'utf8', env, timeout: 25000 })
    return text.trim().split('\n').map(line => JSON.parse(line))
  }
  async function checkBrowser(page: string) {
    for (let i = 0; i < 100; i++) {
      if (await readFile(join(home, page), 'utf8').catch(() => '') === 'done')
        return
      await delay(50)
    }
    assert.fail(`Browser did not finish ${page}`)
  }
  try {
    // Keep the desktop opener away from the user's default browser and profile.
    await writeFile(env.BROWSER, '#!/bin/sh\nexec "$TEST_NODE" "$TEST_DRIVER" --browser "$1"\n', { mode: 0o700 })
    const source = 'examples/video-settings'
    cli('install', source, '--allow', cli('install', source)[0].planId)
    cli('project', 'create', project)
    const [start] = cli('run', 'local:video-settings', '--project', project)
    assert.deepEqual(cli('view', 'setup', '--project', project), [
      { status: 'ready' },
      { status: 'submitted', revision: start.revision + 1 },
    ])
    await checkBrowser('view')
    const [saved] = cli('status', '--project', project)
    assert.equal(saved.runId, start.runId)
    assert.equal(saved.config.subject, '同一会话')
    assert.deepEqual(cli('provider', 'add', 'minimax'), [
      { status: 'ready' },
      { status: 'cancelled' },
    ])
    await checkBrowser('connection')
    assert.deepEqual(cli('provider', 'list')[0].connections, [])
    const video = 'examples/video-production'
    const demo = join(home, '咖啡的一天')
    cli('install', video, '--allow', cli('install', video)[0].planId)
    cli('project', 'create', demo)
    let [run] = cli('run', 'local:video-production', '--project', demo, '--input', 'topic=咖啡', '--config', 'voiceId=demo-voice')
    const args = () => [
      '--project',
      demo,
      '--revision',
      String(run.revision),
      '--request',
      run.requestId,
    ]
    await writeFile(join(demo, 'script.md'), '开场白\n只发送试音内容这四个字')
    run = cli('submit', 'script', 'script.md', ...args())[0]
    run = cli('approve', ...args())[0]
    run = cli('stage', 'narration', ...args())[0]
    env.DECISION = 'connect'
    const [ready, savedConnection] = cli('provider', 'add', 'minimax')
    assert.deepEqual(ready, { status: 'ready' })
    assert.equal(savedConnection.status, 'connected')
    await checkBrowser('connect')
    const alias = 'speech.synthesize'
    env.DECISION = 'bind'
    assert.deepEqual(cli('provider', 'bind', alias, savedConnection.connectionId, ...args()), [
      { status: 'ready' },
      { status: 'authorized', revision: run.revision + 1 },
    ])
    await checkBrowser('bind')
    run = cli('status', '--project', demo)[0]
    assert.equal(run.bindings[alias], '@runwove/minimax-speech')
    const sample = () => [
      'provider',
      'sample',
      alias,
      'voicePreview',
      '--from',
      'script',
      '--line',
      '2',
      '--start',
      '4',
      '--length',
      '4',
      ...args(),
    ]
    env.DECISION = 'cancel'
    assert.deepEqual(cli(...sample()), [
      { status: 'ready' },
      { status: 'cancelled' },
    ])
    await checkBrowser('cancel')
    const sent = join(env.RUNWOVE_HOME, 'sent')
    await assert.rejects(readFile(sent), { code: 'ENOENT' })
    env.DECISION = 'offline'
    assert.deepEqual(cli(...sample()), [
      { status: 'ready' },
      { status: 'check_required' },
    ])
    await checkBrowser('offline')
    run = cli('status', '--project', demo)[0]
    assert.equal(run.unresolved.status, 'unknown')
    env.DECISION = 'reconcile'
    assert.deepEqual(cli('provider', 'reconcile', ...args()), [
      { status: 'ready' },
      { status: 'acknowledged', revision: run.revision + 1 },
    ])
    await checkBrowser('reconcile')
    const [cleared] = cli('status', '--project', demo, '--verify')
    assert.equal(cleared.runId, run.runId)
    assert.equal(cleared.unresolved, undefined)
    assert.equal(cleared.pending, undefined)
    assert.equal(cleared.revision, run.revision + 1)
    await assert.rejects(readFile(sent), { code: 'ENOENT' })
    run = cleared
    env.DECISION = 'sample'
    assert.deepEqual(cli(...sample()), [
      { status: 'ready' },
      { status: 'sampled', revision: run.revision + 1 },
    ])
    await checkBrowser('sample')
    assert.equal(await readFile(sent, 'utf8'), 'sent')
    const [after] = cli('status', '--project', demo, '--verify')
    assert.equal(after.runId, run.runId)
    assert.equal(after.pending.id, 'voicePreview')
    assert.equal(after.pending.status, 'pending')
    console.log('Desktop smoke passed: xdg-open, private URLs, save, resume, cancel, grant, receipt review and mocked sample.')
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--browser')
  await interact(process.argv[3]!)
else
  await smoke()
