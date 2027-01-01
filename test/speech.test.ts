import type { Action, SpeechAdapter, ToolAccess, ToolOffer } from '@runwove/runtime-local'
import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProject, previewSpeech, speechReceipt, startRun, status, updateRun } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { installFixture } from './fixtures'

const alias = 'speech.synthesize'
const offer: ToolOffer = {
  tool: 'mock:voice',
  version: '1.0.0',
  digest: 'mock-v1',
  capability: alias,
  contract: '1.0.0',
  model: 'test-model',
  connection: 'test-account',
  features: ['custom-voice', 'word-timestamps'],
}
const sample = {
  alias,
  from: 'script',
  id: 'voicePreview',
  text: '第一句',
}
const quote = { destination: 'mock-local', currency: 'CNY', maximumMicros: 10000 }

// One second of silence at 8 kHz. No speech service or real account is used.
function silence() {
  const wav = Buffer.alloc(8044, 128)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.byteLength - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(8000, 40)
  return wav
}

let project: string
let access: ToolAccess
let current: Awaited<ReturnType<typeof status>>
const synthesize = vi.fn<SpeechAdapter['synthesize']>()

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), 'runwove-speech-'))
  vi.stubEnv('RUNWOVE_HOME', join(project, 'home'))
  synthesize.mockReset().mockResolvedValue({
    wav: silence(),
    duration: 1,
    words: [
      { text: sample.text, start: 0, end: 1 },
    ],
  })
  access = {
    offers: [offer],
    isAuthorized: () => true,
    speech: {
      quote: () => quote,
      synthesize,
    },
  }
  await createProject(project)
  current = await startRun(project, await installFixture(), {
    inputs: { topic: '试音' },
    config: { voiceId: 'mock-voice' },
  }, access)
  await writeFile(join(project, 'script.md'), '第一句\n第二句')
  for (const action of [
    { type: 'submit', id: 'script', path: 'script.md' },
    { type: 'approve' },
    { type: 'stage', stage: 'narration' },
    { type: 'bind', alias, offer },
  ] satisfies Action[]) {
    current = await updateRun(project, { ...current, action }, access)
  }
  return async () => {
    vi.unstubAllEnvs()
    await rm(project, { recursive: true, force: true })
  }
})

function send(allow: string, text = sample.text) {
  return updateRun(project, {
    ...current,
    action: {
      type: 'speech',
      ...sample,
      text,
      allow,
    },
  }, access)
}

it('checks the approved excerpt, model, live grant and price before dispatching once', async () => {
  const plan = await previewSpeech(project, sample, access)
  expect(plan.quote).toEqual(quote)
  expect(plan.input).toMatchObject({ voice: 'mock-voice', speed: 1.2, text: sample.text })
  await expect(send(plan.planId, '第二句')).rejects.toThrow(/计划有变化/)
  await expect(send(plan.planId, '未审稿')).rejects.toThrow(/原文/)
  access.speech!.quote = () => ({ ...quote, maximumMicros: 20000 })
  await expect(send(plan.planId)).rejects.toThrow(/计划有变化/)
  access.speech!.quote = () => quote
  access.isAuthorized = () => false
  await expect(send(plan.planId)).rejects.toThrow(/授权/)
  access.isAuthorized = () => true
  await writeFile(join(project, 'script.md'), '已变更')
  await expect(send(plan.planId)).rejects.toThrow(/未改动/)
  await writeFile(join(project, 'script.md'), '第一句\n第二句')
  expect(synthesize).not.toHaveBeenCalled()
  const [first, duplicate] = await Promise.all([
    send(plan.planId),
    send(plan.planId),
  ])
  expect(duplicate.receipt).toEqual(first.receipt)
  expect(first.pending).toMatchObject({
    id: 'voicePreview',
    upstream: [plan.sourceRevision],
  })
  expect(first.status).toBe('waiting_user')
  expect(synthesize).toHaveBeenCalledExactlyOnceWith(plan.input, quote, current.requestId)
  expect(await speechReceipt(project, current.requestId)).toMatchObject({ status: 'received', duration: 1, planId: plan.planId })
  expect(await readFile(join(project, plan.output))).toEqual(silence())
})

it('keeps incompatible results for inspection without approving or retrying the call', async () => {
  synthesize.mockResolvedValueOnce({
    wav: silence(),
    duration: 1,
  })
  const plan = await previewSpeech(project, sample, access)
  await expect(send(plan.planId)).rejects.toThrow(/时间戳/)
  expect(await speechReceipt(project, current.requestId)).toMatchObject({ status: 'incompatible' })
  expect(await readFile(join(project, plan.output))).toEqual(silence())
  expect((await status(project, true, access)).pending).toBeUndefined()
  await expect(send(plan.planId)).rejects.toThrow(/禁止自动重试/)
  expect(synthesize).toHaveBeenCalledTimes(1)
})

it('records uncertain dispatch before the call and never echoes provider errors', async () => {
  const plan = await previewSpeech(project, sample, access)
  synthesize.mockRejectedValueOnce(new Error('private provider details'))
  await expect(send(plan.planId)).rejects.toThrow(/^试音结果未知/)
  const after = await status(project, true, access)
  expect(after.status).toBe('waiting_user')
  expect(after.unresolved?.planId).toBe(plan.planId)
  await expect(updateRun(project, {
    ...after,
    action: { type: 'resume' },
  }, access)).rejects.toThrow(/核对/)
  await expect(previewSpeech(project, sample, access)).rejects.toThrow(/核对/)
  expect(await speechReceipt(project, current.requestId)).toMatchObject({ status: 'unknown' })
  await expect(send(plan.planId)).rejects.toThrow(/禁止自动重试/)
  expect(synthesize).toHaveBeenCalledTimes(1)
  const cleared = await updateRun(project, {
    ...after,
    action: { type: 'acknowledge-speech', planId: plan.planId },
  }, access)
  expect(cleared.unresolved).toBeUndefined()
  expect(cleared.status).toBe('waiting_host')
  expect((await previewSpeech(project, sample, access)).planId).not.toEqual(plan.planId)
  expect(synthesize).toHaveBeenCalledTimes(1)
})
