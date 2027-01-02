import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import process from 'node:process'
import { execute, pnpm } from './packages'

// Follow the same steps as the preview README without touching the developer's skills.
export async function verifyPreview(directory: string) {
  const home = await mkdtemp(join(tmpdir(), 'runwove-preview-'))
  const cwd = join(home, '本机 预览')
  const env = {
    HOME: home,
    USERPROFILE: home,
    CI: 'true',
    PATH: [
      dirname(process.execPath),
      process.env.PATH,
    ].join(delimiter),
  }
  const launcher = join(home, '.agents/skills/runwove/scripts/runwove.mjs')
  async function cli(...args: string[]) {
    const { stdout } = await execute(process.execPath, [launcher, ...args, '--json'], { cwd: home, env })
    return JSON.parse(stdout)
  }
  try {
    await cp(directory, cwd, { recursive: true })
    await execute(pnpm, [
      'install',
      '--frozen-lockfile',
      '--ignore-scripts',
    ], { cwd, env })
    await execute(pnpm, ['run', 'setup:skill'], { cwd, env })
    assert.equal((await cli('setup')).status, 'ready')
    assert.deepEqual(await cli('list'), [])
    const source = 'builtin:video-production'
    const preview = await cli('install', source)
    assert.equal(preview.installed, false)
    assert.equal(preview.workflow.name, 'video-production')
    await cli('install', source, '--allow', preview.planId)
    const project = join(home, '咖啡的一天')
    await cli('project', 'create', project)
    const run = await cli('run', 'local:video-production', '--project', project, '--input', 'topic=咖啡', '--config', 'voiceMode=none')
    assert.equal(run.status, 'waiting_host')
    assert.equal(run.workflow.digest, preview.workflow.digest)
    assert.equal((await cli('project', 'list', '咖啡的一天'))[0].projectId, run.projectId)
    assert.equal((await cli('status', '--project', project, '--verify')).runId, run.runId)

    const moved = join(home, '迁移 预览')
    const old = await readFile(launcher, 'utf8')
    await rename(cwd, moved)
    await assert.rejects(execute(pnpm, ['run', 'setup:skill'], { cwd: moved, env }), /--upgrade/)
    const upgrade = [
      'exec',
      'runwove',
      'setup',
      '--upgrade',
      '--json',
    ]
    const { stdout } = await execute(pnpm, upgrade, { cwd: moved, env })
    const result = JSON.parse(stdout)
    assert.equal(result.status, 'upgraded')
    assert.equal(await readFile(join(result.backup, 'scripts/runwove.mjs'), 'utf8'), old)
    assert.equal((await cli('setup', '--upgrade')).status, 'ready')
    assert.equal((await cli('status', '--project', project, '--verify')).runId, run.runId)
    const edited = join(home, '.agents/skills/runwove/SKILL.md')
    await writeFile(edited, 'local changes')
    await assert.rejects(execute(pnpm, upgrade, { cwd: moved, env }), /备份/)
    assert.equal(await readFile(edited, 'utf8'), 'local changes')
    console.log('Preview verified: clean install, offline skill upgrade, backup, project recovery and conflict protection.')
  }
  finally {
    await rm(home, { recursive: true, force: true })
  }
}
