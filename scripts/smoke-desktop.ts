import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

// xdg-open runs this entry point in the isolated test user's browser process.
// Only the browser sees the URL. No remote debugging endpoint or URL file.
async function interact(url: string) {
  const { hostname, pathname, hash } = new URL(url)
  assert.equal(hostname, '127.0.0.1')
  assert.ok(hash.length > 1)
  assert.ok(pathname === '/connection' || pathname === '/view')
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
  await writeFile(join(process.env.HOME!, pathname.slice(1)), 'done')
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
    TEST_DISPLAY: process.env.DISPLAY,
    XAUTHORITY: process.env.XAUTHORITY,
    CHROME: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath(),
    BROWSER: join(home, 'browser'),
    RUNWOVE_CONNECTION_SCREENSHOT: process.env.RUNWOVE_CONNECTION_SCREENSHOT,
    TEST_NODE: process.execPath,
    TEST_DRIVER: import.meta.filename,
  }
  function cli(...args: string[]) {
    const text = execFileSync(process.execPath, [bin, ...args, '--json'], { encoding: 'utf8', env, timeout: 25000 })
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
    console.log('Desktop smoke passed: xdg-open, headed Chromium, private URLs, save, resume and cancel.')
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--browser')
  await interact(process.argv[3]!)
else
  await smoke()
