import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { initWorkflow, installWorkflow, prepareWorkflow } from '@runwove/runtime-local'
import { chromium } from 'playwright-core'
import { connect, cursor } from './mcp-client'

const root = await mkdtemp(join(tmpdir(), 'runwove-web-'))
const bin = resolve('packages/cli/bin/runwove.mjs')
const env = { ...process.env, RUNWOVE_HOME: root }
const server = spawn(process.execPath, [bin, '--json'], {
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
})
const project = join(root, 'projects', '短片测试')
function cli(...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [
    bin,
    ...args,
    '--project',
    project,
    '--json',
  ], { env, encoding: 'utf8' }))
}

try {
  const lines = createInterface({ input: server.stdout })
  const first = await lines[Symbol.asyncIterator]().next()
  assert.ok(!first.done, 'Local CLI exited before printing its URL')
  const { url } = JSON.parse(first.value)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath() })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('response', async (response) => {
      if (!response.ok())
        errors.push(`${response.status()} ${await response.text()}`)
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto(url)
    await page.getByRole('heading', { name: '服务连接' }).waitFor()
    await page.getByRole('button', { name: /^工作流/ }).click()
    await button('查看视频示例').click()
    await page.getByText('确认导入工作流').waitFor()
    assert.equal(new URL(page.url()).hash, '')
    await button('关闭').click()
    assert.deepEqual(cli('list'), [])
    await page.locator('input[type=file]').setInputFiles(resolve('packages/cli/web/example.zip'))
    await button('确认导入').click()
    await page.getByLabel('项目名称').fill('短片测试')
    await page.getByLabel('视频主题').fill('本地交付')
    await page.getByLabel('配音方式').selectOption('none')
    await button('创建项目').click()
    await page.getByText('等待首份产物').waitFor()
    let state = cli('status')
    assert.equal(state.inputs.topic, '本地交付')
    assert.equal(state.config.voiceMode, 'none')
    async function submit(text: string) {
      await writeFile(join(project, 'script.md'), text)
      cli('submit', 'script', 'script.md', '--revision', String(state.revision), '--request', state.requestId)
      await button('刷新').click()
      await page.getByText(text, { exact: true }).waitFor()
    }
    await submit('第一稿')
    const { pending, runId } = cli('status')
    await rm(join(project, '.runwove/objects', pending.digest))
    await button('刷新').click()
    await page.getByRole('alert').filter({ hasText: '审阅快照缺失' }).waitFor()
    await page.getByText('暂时无法预览此修订', { exact: false }).waitFor()
    assert.ok(await button('确认通过').isDisabled())
    if (process.env.RUNWOVE_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.RUNWOVE_SCREENSHOTS, 'missing-snapshot.png'),
      })
    }
    const options = [
      'artifact',
      'repair',
      pending.id,
      '--at',
      String(pending.revision),
      '--run',
      runId,
    ]
    const preview = cli(...options)
    assert.equal(preview.repair, 'snapshot')
    assert.equal(cli(...options, '--allow', preview.planId).status, 'repaired')
    await button('刷新').click()
    await page.getByText('第一稿', { exact: true }).waitFor()
    assert.equal(await page.getByRole('alert').count(), 0)
    await button('退回修改').click()
    await page.locator('textarea').fill('缩短开头')
    await button('提交修改意见').click()
    await page.getByText('已退回', { exact: false }).waitFor()
    state = cli('status')
    assert.equal(state.feedback, '缩短开头')
    const firstRevision = state.artifacts.at(-1).revision
    const { client, call } = await connect(root)
    try {
      const { projectId } = state
      const current = await call('workflow_status', { projectId })
      assert.equal(current.feedback, '缩短开头')
      await writeFile(join(project, 'script.md'), '第二稿')
      await call('workflow_submit', {
        ...cursor(current),
        id: 'script',
        path: 'script.md',
      })
      await button('刷新').click()
      await page.getByText('第二稿', { exact: true }).waitFor()
    }
    finally {
      await client.close()
    }
    const feedback = page.getByText('缩短开头', { exact: true })
    assert.equal(await feedback.count(), 0)
    await page.locator('.outputs button').filter({ hasText: '已退回' }).click()
    await page.getByText('第一稿', { exact: true }).waitFor()
    await page.getByText(`修订 ${firstRevision} · 修改意见`).waitFor()
    await feedback.waitFor()
    assert.equal(await button('确认通过').count(), 0)
    assert.equal(await button('退回修改').count(), 0)
    if (process.env.RUNWOVE_SCREENSHOTS) {
      await page.screenshot({
        path: join(process.env.RUNWOVE_SCREENSHOTS, 'rejected-feedback.png'),
      })
    }
    await page.locator('.outputs button').filter({ hasText: '待审阅' }).click()
    await page.getByText('第二稿', { exact: true }).waitFor()
    assert.equal(await feedback.count(), 0)
    await button('确认通过').click()
    await page.getByText('已通过', { exact: false }).waitFor()
    assert.equal(cli('status').artifacts.at(-1).status, 'approved')
    await button('暂停').click()
    await button('继续运行').waitFor()
    await page.reload()
    await button('继续运行').click()
    await button('暂停').waitFor()
    assert.equal(cli('status').status, 'waiting_host')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByText('第二稿').waitFor()
    assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
    // Two publishers can ship the same version. Use identical CLI, MCP and
    // browser selection semantics while the registry is completely offline.
    process.env.RUNWOVE_HOME = root
    for (const author of ['alice', 'bob']) {
      const source = join(root, author)
      const registry = { origin: 'https://registry.test', author }
      await initWorkflow(source, 'article')
      await appendFile(join(source, 'runwove.yaml'), `author: ${author}\n`)
      const plan = await prepareWorkflow(source, registry)
      await installWorkflow(source, plan.planId, registry)
    }
    const second = await connect(root)
    try {
      const items = cli('list', 'article')
      assert.equal(items.length, 2)
      assert.deepEqual((await second.call('workflow_search', { query: 'article' })).workflows, items)
      await second.denied('workflow_get', { ref: 'article@0.1.0' }, /安装来源/)
      for (const { ref, digest, registry } of items) {
        const info = await second.call('workflow_get', { ref })
        assert.deepEqual(info, cli('inspect', `local:${ref}`))
        assert.deepEqual(info.workflow, {
          name: 'article',
          version: '0.1.0',
          digest,
          registry,
        })
      }
      await button('刷新').click()
      await page.getByRole('button', { name: /^工作流/ }).click()
      await page.getByText(/@alice · https:/).waitFor()
      await page.getByText(/@bob · https:/).waitFor()
      assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
      await page.setViewportSize({ width: 1280, height: 840 })
      if (process.env.RUNWOVE_SCREENSHOTS) {
        await page.screenshot({
          path: join(process.env.RUNWOVE_SCREENSHOTS, 'namespaces.png'),
        })
      }
      await page.getByText(/@bob · https:/).click()
      await page.getByLabel('项目名称').fill('短文测试')
      await page.getByLabel('文章主题').fill('同名工作流')
      await button('创建项目').click()
      await page.getByText('等待首份产物').waitFor()
      const [article] = cli('project', 'list', '短文测试')
      const current = await second.call('workflow_status', { projectId: article.projectId })
      assert.equal(current.workflowRef, items.find((item: { author: string }) => item.author === 'bob').ref)
    }
    finally {
      await second.client.close()
    }
    assert.deepEqual(errors, [])
    console.log('Web smoke passed: import, project, review, CLI and MCP handoff, resume.')
  }
  finally {
    await browser.close()
  }
}
finally {
  server.kill()
  await rm(root, { recursive: true, force: true })
}
