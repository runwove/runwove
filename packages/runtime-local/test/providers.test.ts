import type { Action } from '@runwove/runtime-local'
import { Buffer } from 'node:buffer'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addMiniMax, bindProvider, createLocalRun, listProviders, previewLocalSpeech, removeProvider, revokeProvider, sendLocalSpeech, speechReceipt, status, updateRun } from '@runwove/runtime-local'
import { beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../../../apps/local/server/index'
import { installFixture } from '../../../test/fixtures'

const vault = vi.hoisted(() => new Map<string, string>())
vi.mock('@napi-rs/keyring', () => ({
  AsyncEntry: class {
    constructor(readonly service: string, readonly id: string) {}
    async setPassword(value: string) {
      if (value.includes('locked'))
        throw new Error(value)
      vault.set(this.service + this.id, value)
    }

    async getPassword() {
      return vault.get(this.service + this.id) ?? null
    }

    async deleteCredential() {
      return vault.delete(this.service + this.id)
    }
  },
}))

const key = 'sample-key-for-unit-tests'
const alias = 'speech.synthesize'
const sample = {
  alias,
  from: 'script',
  text: '试音',
  id: 'voicePreview',
}
const network = vi.fn<typeof fetch>()
let home: string

beforeEach(async ({ onTestFinished }) => {
  home = await mkdtemp(join(tmpdir(), 'runwove-providers-'))
  vi.stubEnv('RUNWOVE_HOME', home)
  vi.stubGlobal('fetch', network.mockReset())
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vault.clear()
    await rm(home, { recursive: true, force: true })
  })
})

async function project() {
  const { root } = await createLocalRun('授权测试', await installFixture(), {
    inputs: { topic: '测试' },
    config: { voiceId: 'active' },
  })
  await writeFile(join(root, 'script.md'), '第一句\n试音')
  for (const action of [
    { type: 'submit', id: 'script', path: 'script.md' },
    { type: 'approve' },
    { type: 'stage', stage: 'narration' },
  ] satisfies Action[]) {
    await updateRun(root, {
      ...await status(root),
      action,
    })
  }
  return root
}

async function authorize(root: string, id: string) {
  const plan = await bindProvider(root, alias, id)
  if (!('planId' in plan))
    throw new Error('expected plan')
  await bindProvider(root, alias, id, plan.planId)
  return status(root)
}

async function prepare() {
  const { id } = await addMiniMax(key, 'system')
  const root = await project()
  const state = await authorize(root, id)
  const plan = await previewLocalSpeech(root, sample)
  return { root, state, id, plan }
}

// Split a UTF-8 code point across network chunks; only the aggregate counts.
function response(characters = 4, voices = 0, subtitles = true) {
  const data = {
    base_resp: { status_code: 0 },
    data: {
      status: 2,
      audio: '0000'.repeat(32000),
      subtitles: subtitles
        ? [
            {
              timestamped_words: [
                { word: '试音', time_begin: 20, time_end: 970 },
              ],
            },
          ]
        : [],
    },
    extra_info: { usage_characters: characters, usage_voice_count: voices },
  }
  const bytes = Buffer.from(`data: {"base_resp":{"status_code":0},"data":{"status":1,"audio":"1234"}}\r\n\r\ndata: ${JSON.stringify(data)}\r\n\r\n`)
  const middle = bytes.indexOf('试音') + 1
  return new Response(new ReadableStream({
    start(c) {
      c.enqueue(bytes.subarray(0, middle))
      c.enqueue(bytes.subarray(middle))
      c.close()
    },
  }), {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  })
}

it('keeps keys out of metadata and redacts parsing and storage errors', async () => {
  const server = createApp(home, 'example', () => 'localhost')
  try {
    const headers = { host: 'localhost', authorization: 'Bearer example' }
    for (const body of [
      `{"secret":"${key}"`,
      JSON.stringify({ secret: `locked-${key}`, storage: 'system' }),
    ]) {
      const result = await server.app.request('/api/providers', { method: 'POST', headers, body })
      expect(result.status).toBe(400)
      expect(await result.text()).not.toContain(key)
    }
    expect((await listProviders()).connections).toEqual([])
    await addMiniMax(key, 'system')
    const data = await readFile(join(home, 'profiles/default/minimax.json'), 'utf8')
    expect(data).not.toContain(key)
    expect(JSON.stringify(await listProviders())).not.toContain(key)
    expect(network).not.toHaveBeenCalled()
  }
  finally {
    await server.dispose()
  }
})

it('rejects changed plans, copied projects, expired keys and revoked grants', async () => {
  const { id } = await addMiniMax(key, 'system')
  const root = await project()
  expect((await status(root)).status).toBe('waiting_user')
  await expect(bindProvider(root, alias, id, 'wrong')).rejects.toThrow(/授权计划/)
  await expect(previewLocalSpeech(root, sample)).rejects.toThrow(/授权/)
  const state = await authorize(root, id)
  expect(state.status).toBe('waiting_host')
  const copy = join(home, 'copy')
  await cp(root, copy, { recursive: true })
  expect((await status(copy)).bindings[alias]).toBeUndefined()
  await expect(previewLocalSpeech(copy, sample)).rejects.toThrow(/授权/)
  const { planId } = await previewLocalSpeech(root, sample)
  await revokeProvider(root, alias, id)
  await expect(sendLocalSpeech(root, state, sample, planId)).rejects.toThrow(/授权/)
  await authorize(root, id)
  await expect(sendLocalSpeech(root, state, sample, planId)).rejects.toThrow(/请求已处理/)
  vault.clear()
  expect((await listProviders()).connections[0]?.available).toBe(false)
  expect((await status(root)).status).toBe('waiting_user')
  await removeProvider(id)
  expect((await listProviders()).connections).toEqual([])
  expect(network).not.toHaveBeenCalled()
})

it('dispatches only approved text once and reads aligned PCM and usage across split frames', async () => {
  const { root, state, plan } = await prepare()
  expect(plan.quote.maximumMicros).toBe(1400)
  expect(JSON.stringify(plan)).not.toContain(key)
  await expect(sendLocalSpeech(root, state, { ...sample, text: '第一句' }, plan.planId)).rejects.toThrow(/计划/)
  expect(network).not.toHaveBeenCalled()
  network.mockResolvedValueOnce(response())
  const result = await sendLocalSpeech(root, state, sample, plan.planId)
  expect(result.pending?.id).toBe('voicePreview')
  const again = await sendLocalSpeech(root, state, sample, plan.planId)
  expect(again.receipt).toEqual(result.receipt)
  expect(network).toHaveBeenCalledTimes(1)
  const [url, request] = network.mock.calls[0]!
  expect(url).toBe('https://api.minimax.cn/v1/t2a_v2')
  expect(request?.redirect).toBe('error')
  expect(new Headers(request?.headers).get('authorization')).toBe(`Bearer ${key}`)
  expect(JSON.parse(String(request?.body))).toMatchObject({
    text: '试音',
    subtitle_type: 'word',
    audio_setting: { format: 'pcm' },
    voice_setting: { voice_id: 'active' },
  })
  const receipt = await speechReceipt(root, state.requestId)
  expect(receipt).toMatchObject({
    status: 'received',
    duration: 1,
    words: [
      { text: '试音', start: 0.02, end: 0.97 },
    ],
    usage: { characters: 4, voices: 0 },
  })
  expect(JSON.stringify({ receipt, result })).not.toContain(key)
})

it.each([
  [5, 0, true],
  [4, 1, true],
  [4, 0, false],
] as const)('stops on unexpected billing or missing word alignment (%i, %i, %s)', async (characters, voices, subtitles) => {
  const { root, state, plan } = await prepare()
  network.mockResolvedValueOnce(response(characters, voices, subtitles))
  await expect(sendLocalSpeech(root, state, sample, plan.planId)).rejects.toThrow(/已保留/)
  const result = await status(root)
  expect(result.unresolved?.status).toBe('incompatible')
  expect(result.pending).toBeUndefined()
  expect((await readFile(join(root, plan.output))).length).toBe(64044)
  await expect(sendLocalSpeech(root, state, sample, plan.planId)).rejects.toThrow(/核对/)
  expect(network).toHaveBeenCalledTimes(1)
})

it('keeps an unknown receipt and never echoes a provider transport error', async () => {
  const { root, state, plan } = await prepare()
  network.mockRejectedValueOnce(new Error(key))
  await expect(sendLocalSpeech(root, state, sample, plan.planId)).rejects.toThrow(/^试音结果未知，请先核对服务回执$/)
  expect((await status(root)).unresolved?.status).toBe('unknown')
  await expect(previewLocalSpeech(root, sample)).rejects.toThrow(/核对/)
  expect(network).toHaveBeenCalledTimes(1)
})
