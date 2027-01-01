import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'

// Exercise the built CLI in a fresh process per operation, as an external host would.
const root = await mkdtemp(join(tmpdir(), 'runwove-video-'))
const project = join(root, 'demo')
const bin = resolve('packages/cli/bin/runwove.mjs')
const env = {
  ...process.env,
  RUNWOVE_HOME: join(root, 'home'),
}

function cli(...args: string[]) {
  const output = execFileSync(process.execPath, [
    bin,
    ...args,
    '--project',
    project,
    '--json',
  ], { encoding: 'utf8', env })
  return JSON.parse(output)
}

try {
  const bundle = join(root, 'workflow.zip')
  cli('pack', 'examples/video-production', '--output', bundle)
  const installation = cli('install', bundle)
  assert.deepEqual(cli('list'), [])
  assert.equal(installation.network, false)
  assert.equal(cli('install', bundle, '--allow', installation.planId).digest, installation.workflow.digest)
  cli('project', 'create', project)
  let state = cli('run', 'local:video-production', '--input', 'topic=Runwove', '--config', 'voiceMode=none')
  function act(...args: string[]) {
    state = cli(...args, '--revision', String(state.revision), '--request', state.requestId)
  }
  function review(id: string, file: string) {
    act('submit', id, file)
    assert.equal(state.pending.id, id)
    act('approve')
  }
  assert.equal(state.status, 'waiting_host')
  assert.match(cli('skill', 'writing').content, /口播稿/)
  await writeFile(join(project, 'script.md'), 'Runwove keeps your workflow local.')
  review('script', 'script.md')
  act('stage', 'storyboard')
  await writeFile(join(project, 'board.md'), 'Show the Runwove title card for two seconds.')
  review('storyboard', 'board.md')
  const runId = state.runId
  act('pause')
  const [found] = cli('project', 'list', 'demo')
  assert.equal(found.projectId, state.projectId)
  assert.equal(found.available, true)
  state = cli('status', '--verify')
  assert.equal(state.status, 'paused')
  act('resume')
  assert.equal(state.runId, runId)
  act('stage', 'render')
  assert.equal(state.status, 'waiting_host')
  // Only this test host launches FFmpeg. No executable is loaded from the workflow.
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=0x102438:s=640x360:r=24:d=2',
    '-vf',
    'drawtext=text=\'Runwove\':fontcolor=white:fontsize=64:x=(w-text_w)/2:y=(h-text_h)/2',
    '-c:v',
    'mpeg4',
    '-pix_fmt',
    'yuv420p',
    'preview.mp4',
  ], { cwd: project })
  review('preview', 'preview.mp4')
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-i',
    'preview.mp4',
    '-c',
    'copy',
    '-movflags',
    '+faststart',
    'final.mp4',
  ], { cwd: project })
  const duration = execFileSync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    'final.mp4',
  ], { cwd: project, encoding: 'utf8' })
  assert.equal(Number(duration), 2)
  review('final', 'final.mp4')
  assert.deepEqual((await readdir(project)).filter(name => name.endsWith('.zip')), [])
  const checked = cli('pack', 'examples/video-production', '--check')
  assert.equal(checked.ready, true)
  assert.equal(checked.digest, installation.workflow.digest)
  const repacked = cli('pack', 'examples/video-production', '--output', join(root, 'after.zip'), '--allow', checked.digest)
  assert.equal(repacked.digest, installation.workflow.digest)
  assert.deepEqual(repacked.files, ['WORKFLOW.md', 'runwove.yaml', 'skills/writing/SKILL.md'])
  act('finish')
  assert.equal(state.status, 'completed')
  assert.equal(state.artifacts.length, 4)
  assert.deepEqual(cli('status', '--verify').modified, [])
  const artifact = cli('artifact', 'list').artifacts.find((a: { id: string }) => a.id === 'final')
  const copy = cli('artifact', 'show', 'final', '--at', String(artifact.revision), '--output', 'copy.mp4')
  assert.deepEqual(await readFile(copy.output), await readFile(join(project, 'final.mp4')))
  assert.equal(cli('history').current, runId)
  assert.equal(cli('artifact', 'impact', 'script').affected.length, 4)
  console.log('Video smoke passed: 4 approved local artifacts, unchanged workflow package.')
}
finally {
  await rm(root, { recursive: true, force: true })
}
