import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { connect, cursor } from './mcp-client'

const root = await mkdtemp(join(tmpdir(), 'runwove-mcp-'))
const source = join(root, 'source')
const home = join(root, 'home')
const ref = 'video-production@1.2.0'
const title = '工作台接力'
const path = '文稿.md'
const project = join(home, 'projects', title)
const external = join(root, 'separate')
function cli(...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [
    resolve('packages/cli/bin/runwove.mjs'),
    ...args,
    '--json',
  ], {
    stdio: 'pipe',
    env: { ...process.env, RUNWOVE_HOME: home },
    encoding: 'utf8',
  }))
}

async function start() {
  await cp('examples/video-production', source, { recursive: true })
  const { client, call, denied } = await connect(home, '--source', source)
  try {
    const names = (await client.listTools()).tools.map(tool => tool.name)
    assert.ok(names.includes('workflow_install'))
    assert.deepEqual((await call('workflow_search')).workflows, [])
    const { planId } = await call('workflow_prepare')
    const entry = join(source, 'WORKFLOW.md')
    const original = await readFile(entry, 'utf8')
    await writeFile(entry, `${original}\nchanged`)
    await denied('workflow_install', { planId }, /计划不匹配/)
    await writeFile(entry, original)
    const { digest } = await call('workflow_install', { planId })
    const workflow = { ref, digest }
    const matches = (await call('workflow_search', { query: '视频制作' })).workflows
    assert.deepEqual(matches, cli('list', '视频制作'))
    assert.equal(matches[0].digest, digest)
    assert.deepEqual(cli('list', '视频'), [])
    const description = await call('workflow_get', { ref })
    assert.deepEqual(description, cli('inspect', `local:${ref}`))
    assert.throws(() => cli('run', `local:${ref}`, '--digest', '0'.repeat(64), '--project', project), /工作流内容已改变/)
    assert.deepEqual(description.stages, [
      'script',
      'storyboard',
      'narration',
      'render',
    ])
    assert.match(JSON.stringify((await call('workflow_prepare', { ref })).diagnostics), /inputs.topic/)
    await denied('workflow_run', {
      ...workflow,
      digest: '0'.repeat(64),
      title,
    }, /已改变/)
    const state = await call('workflow_run', { ...workflow, title })
    assert.equal(state.status, 'waiting_user')
    assert.equal(state.root, project)
    const { projectId } = state
    const configured = await call('workflow_configure', {
      ...cursor(state),
      inputs: { topic: 'Runwove' },
      config: { voiceMode: 'none' },
    })
    assert.equal(configured.status, 'waiting_host')
    assert.match(String((await call('skill_get', { projectId, name: 'writing' })).content), /口播稿/)
    await denied('workflow_stage', {
      ...cursor(configured),
      stage: 'render',
      runId: randomUUID(),
    }, /运行已更换/)
    await denied('workflow_submit', {
      ...cursor(configured),
      id: 'script',
      path: '../outside.md',
    }, /路径/)
    await writeFile(join(project, path), '第一稿')
    const args = {
      ...cursor(configured),
      path,
      id: 'script',
    }
    const pending = await call('workflow_submit', args)
    assert.deepEqual((await call('workflow_submit', args)).receipt, pending.receipt)
    const review = {
      ...cursor(pending),
      id: 'script',
      decision: 'approve',
      artifactRevision: pending.revision,
    }
    await denied('workflow_review', { ...review, artifactRevision: 1 }, /待审产物/)
    const rejected = await call('workflow_review', { ...review, decision: 'reject', feedback: '改开头' })
    assert.equal(rejected.feedback, '改开头')
    await denied('workflow_review', review, /请求已处理/)
    await writeFile(join(project, path), '第二稿')
    const next = await call('workflow_submit', {
      ...cursor(rejected),
      path,
      id: 'script',
    })
    await denied('workflow_review', {
      ...review,
      ...cursor(next),
    }, /待审产物/)
    const approval = {
      ...review,
      ...cursor(next),
      artifactRevision: next.revision,
    }
    const approved = await call('workflow_review', approval)
    assert.deepEqual((await call('workflow_review', approval)).receipt, approved.receipt)
    const storyboard = await call('workflow_stage', {
      ...cursor(approved),
      stage: 'storyboard',
    })
    const paused = await call('workflow_pause', cursor(storyboard))
    assert.equal(paused.status, 'paused')
    return { paused, workflow, first: pending.revision }
  }
  finally {
    await client.close()
  }
}

async function verify() {
  const other = cli('project', 'create', external)
  const { paused, workflow, first } = await start()
  const { projectId, runId } = paused
  assert.equal(cli('status', project).runId, runId)
  const { client, call, denied } = await connect(home)
  try {
    assert.ok(!(await client.listTools()).tools.some(tool => tool.name === 'workflow_install'))
    const { projects } = await call('workflow_search')
    assert.ok(Array.isArray(projects) && projects.length === 1 && projects[0].projectId === projectId)
    await denied('workflow_status', { projectId: other.projectId }, /当前范围/)
    await denied('workflow_recovery', { projectId: other.projectId }, /当前范围/)
    const removal = cli('uninstall', ref)
    cli('uninstall', ref, '--allow', removal.planId)
    await denied('workflow_status', { projectId }, /恢复原包/)
    const missing = await call('workflow_recovery', { projectId })
    assert.equal(missing.status, 'missing')
    assert.equal(missing.runId, runId)
    assert.equal(missing.inputs, undefined)
    assert.equal(missing.task, undefined)
    const plan = cli('restore', '--project', project)
    assert.equal(plan.status, 'preview')
    assert.equal(plan.network, false)
    assert.equal(plan.ref, missing.ref)
    cli('restore', '--project', project, '--allow', plan.planId)
    assert.equal((await call('workflow_recovery', { projectId })).status, 'ready')
    const status = await call('workflow_status', { projectId })
    assert.deepEqual(cursor(status), cursor(paused))
    const resumed = await call('workflow_resume', cursor(status))
    assert.equal(resumed.runId, runId)
    await denied('workflow_finish', cursor(resumed), /缺少/)
    const firstDraft = await call('artifact_get', {
      projectId,
      runId,
      id: 'script',
      artifactRevision: first,
    })
    assert.equal(firstDraft.content, '第一稿')
    assert.ok(firstDraft.artifact && typeof firstDraft.artifact === 'object' && 'feedback' in firstDraft.artifact)
    assert.equal(firstDraft.artifact.feedback, '改开头')
    const { affected } = await call('artifact_impact', { projectId, id: 'script' })
    assert.ok(Array.isArray(affected) && affected.length === 1)
    await call('workflow_cancel', cursor(resumed))
    const nextRun = await call('workflow_run', { ...workflow, projectId })
    assert.notEqual(nextRun.runId, runId)
    const result = await call('workflow_result', { projectId, runId })
    assert.equal(result.status, 'cancelled')
    assert.ok(Array.isArray(result.artifacts) && result.artifacts.length === 2)
    assert.equal(result.artifacts[0].feedback, '改开头')
    assert.equal(result.artifacts[1].feedback, undefined)
  }
  finally {
    await client.close()
  }
  const single = await connect(home, '--project', external)
  try {
    await single.denied('workflow_result', { projectId }, /当前范围/)
    await single.denied('workflow_run', { ...workflow, title: '其他项目' }, /指定项目/)
    const run = await single.call('workflow_run', { ...workflow, projectId: other.projectId })
    assert.equal(run.projectId, other.projectId)
  }
  finally {
    await single.client.close()
  }
}

try {
  await verify()
  console.log('MCP smoke passed: import, review, retry, session handoff, history and scope.')
}
finally {
  await rm(root, { recursive: true, force: true })
}
