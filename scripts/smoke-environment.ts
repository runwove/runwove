import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { connect } from './mcp-client'

const home = await mkdtemp(join(tmpdir(), 'runwove-env-'))
const bin = resolve('packages/cli/bin/runwove.mjs')
const ref = 'test-dependencies@1.0.0'
const env = { ...process.env, RUNWOVE_HOME: home }
const server = spawn(process.execPath, [bin, '--json'], {
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
})

function offline() {
  const result = execFileSync(process.execPath, [bin, 'prepare', ref, '--json'], {
    env: { ...env, PATH: '' },
    encoding: 'utf8',
  })
  const state = JSON.parse(result)
  assert.equal(state.reused, true)
  return state.environment.root as string
}

try {
  const lines = createInterface({ input: server.stdout })
  const first = await lines[Symbol.asyncIterator]().next()
  assert.ok(!first.done)
  const { url } = JSON.parse(first.value)
  const { client, call, denied } = await connect(home, '--source', resolve('test/fixtures/registry'))
  try {
    const { digest } = await call('workflow_install', { planId: (await call('workflow_prepare')).planId })
    const state = await call('workflow_run', { ref, digest, title: '依赖验证' })
    assert.equal(state.status, 'waiting_host')
    const plan = await call('environment_plan', { ref })
    assert.deepEqual(plan.modules, ['is-number@6.0.0', 'is-odd@3.0.1'])
    await denied('environment_prepare', {
      ref,
      planId: '0'.repeat(64),
    }, /计划不匹配/)
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath() })
    try {
      const page = await browser.newPage()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.goto(url)
      await button('依赖验证').click()
      await button('查看依赖计划').click()
      await page.getByText('is-number@6.0.0').waitFor()
      if (process.env.RUNWOVE_SCREENSHOT)
        await page.screenshot({ path: process.env.RUNWOVE_SCREENSHOT })
      await button('关闭').click()
      assert.equal((await call('environment_plan', { ref })).ready, false)
      await button('查看依赖计划').click()
      await button('确认联网准备').click()
      await page.getByText(/依赖已就绪/).waitFor({ timeout: 125000 })
    }
    finally {
      await browser.close()
    }
    const root = offline()
    const metadata = join(root, 'package.json')
    assert.equal(JSON.parse(await readFile(metadata, 'utf8')).scripts, undefined)
    const entry = createRequire(metadata).resolve('is-odd')
    assert.ok(createRequire(entry).resolve('is-number').startsWith(root))
    await writeFile(entry, 'modified')
    assert.equal((await call('environment_plan', { ref })).ready, false)
    const repair = await call('environment_plan', { ref })
    assert.equal((await call('environment_prepare', { ref, planId: repair.planId })).reused, false)
    assert.notEqual(offline(), root)
    assert.equal(await readFile(entry, 'utf8'), 'modified')
    const report = await call('workflow_prepare', { ref, stage: 'render' })
    assert.equal((report.diagnostics as { ready: boolean }).ready, true)
    console.log('Browser approval, pnpm install, CLI offline reuse, MCP repair and phase check passed.')
  }
  finally {
    await client.close()
  }
}
finally {
  server.kill()
  await rm(home, { recursive: true, force: true })
}
