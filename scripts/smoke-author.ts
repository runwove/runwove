import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
import { connect } from './mcp-client'

const dir = await mkdtemp(join(tmpdir(), 'runwove-dev-'))
const bin = resolve('packages/cli/bin/runwove.mjs')
const source = join(dir, 'my-article')
const env = {
  ...process.env,
  RUNWOVE_HOME: join(dir, 'author'),
}
function cli(...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [bin, ...args, '--json'], { env, encoding: 'utf8' }))
}

async function debug() {
  const server = spawn(process.execPath, [
    bin,
    'dev',
    source,
    '--input',
    'topic=作者试用',
    '--json',
  ], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    const lines = createInterface({ input: server.stdout })
    const first = await lines[Symbol.asyncIterator]().next()
    assert.ok(!first.done)
    const { url, home } = JSON.parse(first.value)
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromium.executablePath() })
    try {
      const page = await browser.newPage({
        viewport: { width: 1360, height: 900 },
      })
      page.setDefaultTimeout(9500)
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.goto(url)
      await button('outline').waitFor()
      assert.equal(await page.getByLabel('文章主题').inputValue(), '作者试用')
      if (process.env.RUNWOVE_SCREENSHOT)
        await page.screenshot({ path: process.env.RUNWOVE_SCREENSHOT, fullPage: true })
      await page.getByLabel('文章主题').fill('')
      await page.getByText('缺少文章主题', { exact: false }).waitFor()
      await page.getByLabel('文章主题').fill('新主题')
      await page.getByText('当前阶段未发现缺项').waitFor()
      await button('write').click()
      await page.getByText('基于已确认的提纲', { exact: false }).waitFor()
      const entry = join(source, 'WORKFLOW.md')
      const original = await readFile(entry, 'utf8')
      await writeFile(entry, '# incomplete')
      await page.getByRole('alert').filter({ hasText: '入口缺少' }).waitFor()
      assert.equal(await button('安装快照并开始调试').isDisabled(), true)
      await writeFile(entry, original.replace('三个核心观点', '两个核心观点'))
      await button('outline').click()
      await page.getByText('两个核心观点', { exact: false }).waitFor()
      assert.equal(await page.getByLabel('文章主题').inputValue(), '新主题')
      await page.getByLabel('项目名称').fill('作者验证')
      await button('安装快照并开始调试').click()
      await page.getByText('等待首份产物').waitFor()
      const { call, client } = await connect(home)
      try {
        const { projects } = await call('workflow_search', { query: '作者验证' })
        assert.ok(Array.isArray(projects) && projects.length === 1)
        const run = await call('workflow_status', { projectId: projects[0].projectId })
        assert.deepEqual(run.inputs, { topic: '新主题' })
        assert.match(JSON.stringify(run.task), /两个核心观点/)
      }
      finally {
        await client.close()
      }
      await button('调试').click()
      await page.setViewportSize({ width: 390, height: 844 })
      await button('outline').waitFor()
      assert.ok(await page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))
      assert.deepEqual(errors, [])
    }
    finally {
      await browser.close()
    }
  }
  finally {
    server.kill()
  }
}

async function importExisting() {
  const input = join(dir, '旧工程')
  const output = join(dir, '咖啡 制作')
  const marker = join(input, 'executed')
  await mkdir(join(input, '.agents/skills/outline'), { recursive: true })
  await mkdir(join(input, 'scripts'))
  await writeFile(join(input, 'package.json'), JSON.stringify({
    scripts: { postinstall: 'node scripts/main.mjs' },
    engines: { node: '>=24' },
  }))
  const secret = 'private-sample-do-not-copy'
  await writeFile(join(input, '.agents/skills/outline/SKILL.md'), secret)
  await writeFile(join(input, 'preview.mp4'), secret)
  await writeFile(join(input, 'scripts/main.mjs'), `import {writeFileSync} from 'node:fs'
writeFileSync(${JSON.stringify(marker)}, process.env.SPEECH_KEY || '${secret}')`)
  const args = [
    'import',
    input,
    '--output',
    output,
    '--name',
    'coffee',
  ]
  const plan = cli(...args)
  assert.equal(plan.saved, false)
  assert.deepEqual(plan.found.fields, ['SPEECH_KEY'])
  assert.ok(!JSON.stringify(plan).includes(secret))
  await assert.rejects(stat(output), { code: 'ENOENT' })
  const saved = cli(...args, '--allow', plan.planId)
  assert.equal(saved.saved, true)
  assert.deepEqual(saved.files, plan.files)
  const archive = join(dir, 'coffee.zip')
  function blocked(status: number, ...args: string[]) {
    const result = spawnSync(process.execPath, [bin, 'pack', output, ...args, '--json'], { env, encoding: 'utf8' })
    assert.equal(result.status, status)
    assert.ok(!(result.stdout + result.stderr).includes(secret))
    return JSON.parse(result.stdout || result.stderr)
  }
  assert.equal(blocked(2, '--check').findings[0].code, 'skill')
  await writeFile(join(output, 'skills/outline/SKILL.md'), '按起因、经过和结果规划短片。')
  const readme = join(output, 'README.md')
  await writeFile(readme, `MINIMAX_API_KEY=${secret}`)
  assert.equal(blocked(2, '--check').findings[0].code, 'credential')
  assert.match(blocked(1, '--output', archive).error, /README.md:1/)
  assert.match(blocked(1, '--check', '--output', archive).error, /用法/)
  await rm(readme)
  const report = cli('pack', output, '--check')
  assert.ok(report.ready)
  await writeFile(readme, '公开说明')
  assert.match(blocked(1, '--output', archive, '--allow', report.digest).error, /不一致/)
  await assert.rejects(stat(archive), { code: 'ENOENT' })
  await rm(readme)
  assert.deepEqual(cli('validate', output).stages, ['plan', 'deliver'])
  assert.ok(cli('dev', output, '--once', '--input', 'goal=咖啡').diagnostics.ready)
  const packed = cli('pack', output, '--output', archive, '--allow', report.digest)
  assert.equal(packed.digest, report.digest)
  assert.deepEqual(packed.files, report.files)
  assert.deepEqual(packed.files, ['WORKFLOW.md', 'runwove.yaml', 'skills/outline/SKILL.md'])
  cli('install', archive, '--allow', cli('install', archive).planId)
  const project = join(dir, 'project')
  cli('project', 'create', project)
  const run = cli('run', 'local:coffee', '--project', project, '--input', 'goal=咖啡')
  assert.equal(run.workflow.digest, packed.digest)
  assert.equal(run.stageId, 'plan')
  assert.match(cli('skill', 'outline', '--project', project).content, /规划短片/)
  await assert.rejects(stat(marker), { code: 'ENOENT' })
}

async function handoff() {
  const archive = join(dir, 'workflow.zip')
  const { digest } = cli('pack', source, '--check')
  const packed = cli('pack', source, '--output', archive, '--allow', digest)
  assert.deepEqual(packed.files, ['WORKFLOW.md', 'runwove.yaml'])
  const home = join(dir, '独立 用户')
  await mkdir(home)
  const options = {
    cwd: home,
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
  }
  execFileSync(process.execPath, [bin, 'setup'], options)
  const launcher = join(home, '.agents/skills/runwove/scripts/runwove.mjs')
  function user(...args: string[]) {
    return JSON.parse(execFileSync(process.execPath, [launcher, ...args, '--json'], { ...options, encoding: 'utf8', stdio: 'pipe' }))
  }
  assert.deepEqual(user('list'), [])
  const plan = user('install', archive)
  assert.equal(plan.workflow.version, '0.1.0')
  user('install', archive, '--allow', plan.planId)
  await rm(archive)
  const project = join(home, '用户 项目')
  user('project', 'create', project)
  const [match] = user('list', '主题短文')
  const ref = `local:${match.name}@${match.version}`
  const { workflow, manifest } = user('inspect', ref)
  assert.equal(workflow.digest, packed.digest)
  assert.equal(manifest.inputs.topic.required, true)
  let run = user('run', ref, '--digest', workflow.digest, '--project', project, '--input', 'topic=交付')
  function act(...args: string[]) {
    run = user(...args, '--project', project, '--request', run.requestId, '--revision', String(run.revision))
  }
  for (const [stage, id] of [
    ['outline', 'outline'],
    ['write', 'article'],
  ] as const) {
    if (stage !== run.stageId)
      act('stage', stage)
    const path = `${id}.md`
    await writeFile(join(project, path), `# ${id}`)
    act('submit', id, path)
    if (id === 'article') {
      act('reject', '补充结尾')
      const [found] = user('project', 'list', '用户 项目')
      const saved = user('status', '--verify', '--project', found.root)
      assert.equal(saved.runId, run.runId)
      assert.equal(saved.feedback, '补充结尾')
      const first = saved.artifacts.at(-1)
      assert.equal(first.feedback, '补充结尾')
      run = saved
      await writeFile(join(project, path), '# 第二稿')
      act('submit', id, path, '--from', 'outline')
      assert.equal(run.feedback, undefined)
      const draft = user('artifact', 'show', id, '--at', String(first.revision), '--project', project)
      assert.equal(draft.content, '# article')
      assert.equal(draft.artifact.feedback, '补充结尾')
    }
    act('approve')
  }
  const article = run.artifacts.at(-1)
  await rm(join(project, '.runwove/objects', article.digest))
  assert.throws(() => act('finish'), /快照/)
  const repair = [
    'artifact',
    'repair',
    'article',
    '--project',
    project,
    '--at',
    String(article.revision),
  ]
  const preview = user(...repair)
  assert.equal(preview.repair, 'snapshot')
  user(...repair, '--allow', preview.planId)
  act('finish')
  assert.equal(run.status, 'completed')
  assert.equal(run.artifacts.length, 3)
  const approved = run.artifacts.at(-1)
  const snapshot = user('artifact', 'show', 'article', '--at', String(approved.revision), '--project', project)
  assert.equal(snapshot.content, await readFile(join(project, approved.path), 'utf8'))
  assert.deepEqual(cli('list'), [])
  assert.deepEqual(cli('project', 'list'), [])
  assert.equal(cli('pack', source, '--check').digest, digest)
}

function publicationTemplate() {
  const fresh = join(dir, 'first-publication')
  for (const args of [
    [
      'init',
      fresh,
      '--author',
      'studio',
      '--author',
      'other',
    ],
    [
      'init',
      fresh,
      '--license',
      'MIT',
      '--license',
      'ISC',
    ],
    ['pack', source, '--author', 'studio'],
    [
      'dev',
      source,
      '--once',
      '--license',
      'MIT',
    ],
  ]) {
    const result = spawnSync(process.execPath, [bin, ...args, '--json'], { env, encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(JSON.parse(result.stderr).error, /仅用于 init/)
  }
  const created = cli('init', fresh, '--name', 'first', '--author', 'studio', '--license', 'MIT')
  assert.equal(created.name, 'first')
  const report = cli('publish', fresh, '--check')
  assert.equal(report.ready, true)
  assert.deepEqual(report.files, created.files)
  assert.equal(report.planId, undefined)
}

try {
  cli('init', source)
  publicationTemplate()
  const report = cli('dev', source, '--once', '--input', 'topic=主题')
  assert.equal(report.diagnostics.ready, true)
  await debug()
  await handoff()
  await importExisting()
  console.log('Author smoke passed: import, init, live diagnostics, MCP, isolated install and delivery.')
}
finally {
  await rm(dir, { recursive: true, force: true })
}
