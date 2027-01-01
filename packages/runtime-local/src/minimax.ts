import type { ToolOffer } from './capabilities'
import type { SpeechAdapter } from './speech'
import { Buffer } from 'node:buffer'

export const endpoint = 'https://api.minimax.cn/v1/t2a_v2'
const model = 'speech-2.8-hd'
const rate = 32000
const maxBytes = 16 * 1024 * 1024 - 44

export function minimaxOffer(connection: string): ToolOffer {
  return {
    tool: '@runwove/minimax-speech',
    version: '1.0.0',
    digest: 'local:minimax-speech@1.0.0',
    capability: 'speech.synthesize',
    contract: '1.0.0',
    features: ['custom-voice', 'word-timestamps'],
    model,
    connection,
  }
}

// Only already activated voices are eligible. Budget two billable characters
// per UTF-16 code unit at CNY 3.50/10k. This is a local estimate, not a wallet cap.
const quote: SpeechAdapter['quote'] = ({ binding, text, speed, voice }) => {
  if (binding.model !== model || !/^[\w-]{1,256}$/.test(voice) || speed < 0.5 || speed > 2 || !Number.isFinite(speed))
    throw new Error('请核对 MiniMax 已激活音色 ID、模型和语速')
  return { destination: endpoint, currency: 'CNY', maximumMicros: text.length * 700 }
}

// Request raw 16-bit mono PCM. Streaming includes the word alignment in the
// same response, so no provider-controlled subtitle URL needs to be opened.
function wave(hex: unknown) {
  if (typeof hex !== 'string' || !hex.length || hex.length > maxBytes * 2 || hex.length % 4 || /[^0-9a-f]/i.test(hex))
    throw new Error('无效的 MiniMax 音频')
  const length = hex.length / 2
  const wav = Buffer.alloc(44 + length)
  wav.write('RIFF')
  wav.writeUInt32LE(36 + length, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(length, 40)
  wav.write(hex, 44, 'hex')
  return { wav, duration: length / (rate * 2) }
}

function words(segments: unknown) {
  if (!Array.isArray(segments) || !segments.length || segments.length > 600)
    return
  const records = []
  for (const segment of segments) {
    const entries = segment?.timestamped_words
    if (!Array.isArray(entries) || !entries.length || entries.length + records.length > 600)
      return
    for (const item of entries) {
      if (typeof item?.word !== 'string' || !Number.isFinite(item.time_begin) || !Number.isFinite(item.time_end))
        return
      records.push({ text: item.word, start: item.time_begin / 1000, end: item.time_end / 1000 })
    }
  }
  return records
}

async function readStream(response: Response) {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel()
    throw new Error('MiniMax 服务未提供语音流')
  }
  const decoder = new TextDecoder()
  const partial: string[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes * 4 + 2 * 1024 * 1024)
      throw new Error('试音响应超过限制')
    const lines = decoder.decode(chunk, { stream: true }).split('\n')
    const tail = lines.pop()!
    for (const part of lines) {
      partial.push(part)
      const line = partial.join('')
      partial.length = 0
      if (!line.startsWith('data:'))
        continue
      const frame = JSON.parse(line.slice(5))
      if (frame?.base_resp?.status_code !== 0)
        throw new Error('试音服务未返回成功状态')
      if (frame.data?.status === 2) {
        const { usage_characters, usage_voice_count } = frame.extra_info ?? {}
        return {
          ...wave(frame.data.audio),
          words: words(frame.data.subtitles),
          usage: {
            characters: usage_characters,
            voices: usage_voice_count ?? 0,
          },
        }
      }
    }
    if (tail)
      partial.push(tail)
  }
  throw new Error('未收到完整试音响应')
}

export function minimaxSpeech(secret: () => Promise<string>): SpeechAdapter {
  return {
    quote,
    async synthesize(input, limit) {
      const current = quote(input)
      if (limit.destination !== endpoint || limit.currency !== current.currency || limit.maximumMicros !== current.maximumMicros)
        throw new Error('请重新确认 MiniMax 试音费用')
      const response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(120000),
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${await secret()}` },
        body: JSON.stringify({
          model,
          text: input.text,
          stream: true,
          stream_options: { exclude_aggregated_audio: false },
          voice_setting: {
            voice_id: input.voice,
            speed: input.speed,
            vol: 1,
            pitch: 0,
          },
          audio_setting: { sample_rate: rate, format: 'pcm', channel: 1 },
          subtitle_enable: true,
          subtitle_type: 'word',
          output_format: 'hex',
        }),
      })
      const result = await readStream(response)
      const { characters, voices } = result.usage
      // Never copy arbitrary service response fields into a project receipt.
      const valid = Number.isSafeInteger(characters) && characters >= 0 && Number.isSafeInteger(voices) && voices >= 0
      return {
        ...result,
        usage: valid
          ? { characters, voices }
          : undefined,
        reviewUsage: !valid || voices > 0 || characters * 350 > limit.maximumMicros,
      }
    },
  }
}
