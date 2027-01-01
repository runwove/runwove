import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'

const root = await mkdtemp(join(tmpdir(), 'runwove-view-'))
const project = join(root, 'project')
const bin = resolve('packages/cli/bin/runwove.mjs')
const env = {
  ...process.env,
  RUNWOVE_HOME: join(root, 'home'),
}

function cli(...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [
    bin,
    ...args,
    '--project',
    project,
    '--json',
  ], { env, encoding: 'utf8' }))
}

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath() })
try {
  const source = join(root, 'example.zip')
  cli('pack', 'examples/video-settings', '--output', source)
  cli('install', source, '--allow', cli('install', source).planId)
  cli('project', 'create', project)
  const start = cli('run', 'local:video-settings')
  assert.equal(start.views[0].id, 'setup')
  const page = await browser.newPage({
    viewport: { width: 1200, height: 960 },
  })
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  async function visit(id: string, action: string, interact: () => Promise<void>) {
    const child = spawn(process.execPath, [
      bin,
      'view',
      id,
      '--project',
      project,
      '--no-open',
      '--json',
    ], {
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const closed = once(child, 'close')
    try {
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
      async function message() {
        const line = await lines.next()
        assert.ok(!line.done, 'Missing view receipt')
        return JSON.parse(line.value)
      }
      const ready = await message()
      assert.equal(ready.status, 'ready')
      await page.goto(ready.url)
      await page.locator('form').waitFor()
      assert.equal(new URL(page.url()).hash, '')
      await interact()
      await page.getByRole('button', { name: action }).click()
      await page.locator('.done').waitFor()
      const result = await message()
      assert.equal((await closed)[0], 0)
      assert.equal(result.status, action === '保存并返回会话'
        ? 'submitted'
        : 'cancelled')
      assert.equal(await page.evaluate('sessionStorage.getItem("local-token")'), null)
    }
    finally {
      child.kill()
    }
  }

  await visit('setup', '保存并返回会话', async () => {
    await page.getByLabel('短片主题').fill('咖啡的一天')
    await page.getByLabel('画幅').selectOption('9:16')
    await page.getByRole('slider').press('ArrowRight')
    await page.getByLabel('创作备注').fill('从清晨的第一杯咖啡开始，保留磨豆和冲泡的声音。')
    if (process.env.RUNWOVE_SCREENSHOT)
      await page.screenshot({ path: process.env.RUNWOVE_SCREENSHOT, fullPage: true })
    await page.getByRole('switch').click()
  })
  const saved = cli('status')
  assert.equal(saved.revision, start.revision + 1)
  assert.equal(saved.config.aspectRatio, '9:16')
  assert.equal(saved.config.pace, 1.3)
  assert.equal(saved.config.subtitles, false)
  assert.ok(saved.config.notes.includes('清晨'))
  await visit('setup', '取消', async () => {
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
    await page.getByLabel('短片主题').fill('丢弃修改')
  })
  const unchanged = cli('status')
  assert.equal(unchanged.revision, saved.revision)
  assert.equal(unchanged.config.subject, '咖啡的一天')
  await page.screenshot({
    path: join(project, 'cover.png'),
  })
  function act(state: typeof start, ...args: string[]) {
    return cli(...args, '--revision', String(state.revision), '--request', state.requestId)
  }
  const pending = act(saved, 'submit', 'cover', 'cover.png')
  await visit('review', '关闭', async () => {
    await page.getByRole('img').waitFor()
    await page.locator('img').evaluate('img => img.decode()')
    assert.equal(await page.getByRole('button').count(), 1)
  })
  act(act(pending, 'approve'), 'stage', 'deliver')
  await visit('deliver', '保存并返回会话', async () => {
    await page.getByLabel('交付封面').selectOption('cover.png')
  })
  assert.equal(cli('status').config.poster, 'cover.png')
  assert.deepEqual(errors, [])
  console.log('View smoke passed: submit, cancel, mobile layout, preview, approved file and shutdown.')
}
finally {
  await browser.close()
  await rm(root, { recursive: true, force: true })
}
