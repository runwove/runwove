import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'

// Shared by the system keyring and desktop smoke tests. Never send a real request.
globalThis.fetch = async (url, init) => {
  assert.equal(url, 'https://api.minimax.cn/v1/t2a_v2')
  assert.equal(init.redirect, 'error')
  assert.match(init.headers.Authorization, /^Bearer test-/)
  assert.equal(JSON.parse(init.body).text, '试音内容')
  if (process.env.DECISION === 'offline')
    throw new Error('Simulated interruption')
  await writeFile(join(process.env.RUNWOVE_HOME, 'sent'), 'sent', { flag: 'wx' })
  const frame = {
    base_resp: { status_code: 0 },
    data: {
      status: 2,
      audio: '0000'.repeat(32000),
      subtitles: [
        {
          timestamped_words: [
            { word: '试音内容', time_begin: 0, time_end: 1000 },
          ],
        },
      ],
    },
    extra_info: { usage_characters: 8 },
  }
  return new Response(`data: ${JSON.stringify(frame)}\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}
