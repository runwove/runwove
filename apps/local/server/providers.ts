import type { Request, SpeechSample } from '@runwove/runtime-local'
import type { Hono } from 'hono'
import { addMiniMax, bindProvider, listProviders, previewLocalSpeech, removeProvider, revokeProvider, sendLocalSpeech, updateRun } from '@runwove/runtime-local'

type Cursor = Pick<Request, 'runId' | 'requestId' | 'revision'>
interface Binding { alias: string, connection: string, allow?: string }
type Sample = Cursor & SpeechSample & { allow?: string, activated?: boolean, acknowledge?: string, receiptId?: string }

export async function saveConnection(input: unknown) {
  if (!input || typeof input !== 'object' || !('secret' in input) || !('storage' in input)
    || Object.keys(input).length !== 2) {
    throw new Error('请在本机连接页填写 API Key')
  }
  return addMiniMax(input.secret, input.storage)
}

// Only the authenticated Local UI has these routes. No key input on CLI or MCP.
export function registerProviders(app: Hono, root: (projectId: string) => Promise<string>) {
  app.get('/api/providers', async c => c.json(await listProviders()))
  app.post('/api/providers', async (c) => {
    return c.json(await saveConnection(await c.req.json<unknown>().catch(() => null)))
  })
  app.delete('/api/providers/:id', async c => c.json(await removeProvider(c.req.param('id'))))
  app.post('/api/providers/:id/bind', async (c) => {
    const { alias, connection, allow } = await c.req.json<Binding>()
    return c.json(await bindProvider(await root(c.req.param('id')), alias, connection, allow))
  })
  app.post('/api/providers/:id/revoke', async (c) => {
    const { alias, connection } = await c.req.json<Binding>()
    return c.json(await revokeProvider(await root(c.req.param('id')), alias, connection))
  })
  app.post('/api/providers/:id/voice', async (c) => {
    const projectId = c.req.param('id')
    const { runId, requestId, revision, voice } = await c.req.json<Cursor & { voice: string }>()
    if (!runId || typeof voice !== 'string' || !/^[\w-]{1,256}$/.test(voice))
      throw new Error('请核对音色 ID')
    return c.json(await updateRun(await root(projectId), {
      projectId,
      runId,
      requestId,
      revision,
      action: {
        type: 'configure',
        options: {
          config: { voiceId: voice },
        },
      },
    }))
  })
  app.post('/api/providers/:id/sample', async (c) => {
    const projectId = c.req.param('id')
    const path = await root(projectId)
    const { alias, id, from, text, requestId, revision, runId, allow, activated, acknowledge, receiptId } = await c.req.json<Sample>()
    const cursor = {
      projectId,
      runId,
      requestId,
      revision,
    }
    const sample = { alias, id, from, text }
    if (typeof acknowledge === 'string') {
      if (typeof receiptId !== 'string')
        throw new TypeError('请刷新试音记录后重新核对')
      return c.json(await updateRun(path, {
        ...cursor,
        action: { type: 'acknowledge-speech', planId: acknowledge, receiptId },
      }))
    }
    if (![alias, id, from, text].every(v => typeof v === 'string' && v.length > 0 && v.length <= 300))
      throw new Error('请核对试音参数')
    if (allow === undefined)
      return c.json(await previewLocalSpeech(path, sample))
    if (activated !== true || !runId || typeof allow !== 'string')
      throw new Error('只允许使用已激活的音色，请核对费用和试音计划')
    return c.json(await sendLocalSpeech(path, cursor, sample, allow))
  })
}
