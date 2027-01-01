import type { Action, ToolAccess, ToolOffer } from '@runwove/runtime-local'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { createProject, startRun, status, updateRun } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { installFixture } from './fixtures'

const alias = 'speech.synthesize'
const offer: ToolOffer = {
  tool: 'mock:voice',
  version: '3.0.0',
  digest: 'mock-v3',
  capability: alias,
  contract: '1.1.0',
  model: 'voice',
  connection: 'test-account',
  features: ['custom-voice', 'word-timestamps'],
}
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'runwove-bind-'))
  vi.stubEnv('RUNWOVE_HOME', join(root, 'home'))
  await createProject(root)
  return async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('rechecks live grants and keeps text approvals when switching voice tools', async () => {
  const pin = await installFixture()
  const replacement = { ...offer, model: 'replacement' }
  const privateOffer = { ...offer, internal: 'do-not-persist' }
  let current = await startRun(root, pin, {
    inputs: { topic: 'Demo' },
    config: { voiceId: 'mock-voice' },
  })
  const access: ToolAccess = {
    offers: [
      privateOffer,
      replacement,
      { ...offer, features: [] },
    ],
    isAuthorized: (scope, key, tool) => scope.workflow.digest === pin.digest && scope.projectId === current.projectId
      && key === alias && tool.connection === 'test-account',
  }
  const denied = {
    ...access,
    isAuthorized: () => false,
  }
  async function act(action: Action) {
    current = await updateRun(root, { ...current, action }, access)
  }
  await writeFile(join(root, 'script.md'), 'First line')
  await act({ type: 'submit', id: 'script', path: 'script.md' })
  await act({ type: 'approve' })
  await act({ type: 'stage', stage: 'narration' })
  expect(current.candidates[alias]).toHaveLength(2)
  expect(current.status).toBe('waiting_user')
  const action: Action = { type: 'bind', alias, offer: current.candidates[alias]![0]! }
  await expect(updateRun(root, { ...current, action }, denied)).rejects.toThrow(/授权/)
  await act(action)
  expect(current.status).toBe('waiting_host')
  expect((await status(root, true, access)).bindings[alias]).toBe(offer.tool)
  expect((await status(root, true, denied)).bindings[alias]).toBeUndefined()
  expect((await status(root, true)).findings.some(f => f.message.includes('原绑定不可用'))).toBe(true)
  expect(JSON.stringify(current)).not.toContain('do-not-persist')
  expect(await readFile(join(root, '.runwove/state.json'), 'utf8')).not.toContain('do-not-persist')
  await writeFile(join(root, 'test.wav'), 'RIFF0000WAVEtest')
  await act({
    type: 'submit',
    id: 'voicePreview',
    path: 'test.wav',
    from: ['script'],
  })
  await act({ type: 'approve' })
  // Exercise tool discovery without depending on the machine's FFmpeg installation.
  vi.stubEnv('PATH', root)
  await act({ type: 'stage', stage: 'render' })
  const tools = ['ffmpeg', 'ffprobe']
  expect(current.findings.filter(f => f.severity === 'blocking').map(f => f.field))
    .toEqual(tools.map(tool => `environment.tools.${tool}`))
  for (const tool of tools) {
    await writeFile(join(root, process.platform === 'win32'
      ? `${tool}.cmd`
      : tool), '', { mode: 0o700 })
  }
  await writeFile(join(root, 'test.mp4'), '0000ftypmock')
  await act({
    type: 'submit',
    id: 'preview',
    path: 'test.mp4',
    from: ['voicePreview'],
  })
  await act({ type: 'approve' })
  await act({ type: 'bind', alias, offer: replacement })
  expect(current.artifacts.map(a => a.status)).toEqual(['approved', 'stale', 'stale'])
  await act({ type: 'cancel' })
  const next = await startRun(root, pin, {
    inputs: { topic: 'New' },
  }, denied)
  expect(next.toolPins[alias]?.model).toBe(replacement.model)
  expect(next.bindings[alias]).toBeUndefined()
  expect(next.findings.some(f => f.message.includes('授权'))).toBe(true)
})

it('does not complete with unresolved mandatory capabilities in a skipped stage', async () => {
  const source = await mkdtemp(join(root, 'source-'))
  await writeFile(join(source, 'WORKFLOW.md'), '## script\nWrite\n## speech\nListen')
  await writeFile(join(source, 'runwove.yaml'), `schemaVersion: 1
kind: workflow
name: sample
runtime: { mode: host }
entry: WORKFLOW.md
requires:
  capabilities:
    speech.synthesize: { version: ^1.0.0, stage: speech }
permissions:
  capabilities: [speech.synthesize]
`)
  const pin = await installFixture(source)
  const run = await startRun(root, pin)
  expect(run.status).toBe('waiting_host')
  await expect(updateRun(root, {
    ...run,
    action: { type: 'finish' },
  })).rejects.toThrow(/speech/)
  expect((await status(root)).revision).toBe(1)
})
