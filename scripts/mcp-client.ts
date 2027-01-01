import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import process from 'node:process'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

export function cursor({ projectId, runId, revision, requestId }: Record<string, unknown>) {
  return {
    projectId,
    runId,
    revision,
    requestId,
  }
}

export async function connect(home: string, ...args: string[]) {
  const client = new Client({ name: 'runwove-smoke', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      resolve('packages/cli/bin/runwove.mjs'),
      'mcp',
      ...args,
    ],
    env: { RUNWOVE_HOME: home },
  })
  await client.connect(transport)
  return {
    client,
    async call(name: string, params: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: params })
      const first = result.content[0]
      assert.ok(first?.type === 'text')
      assert.ok(!result.isError, first.text)
      assert.ok(result.structuredContent && typeof result.structuredContent === 'object' && !Array.isArray(result.structuredContent))
      assert.deepEqual(JSON.parse(first.text), result.structuredContent)
      return result.structuredContent as Record<string, unknown>
    },
    async denied(name: string, params: Record<string, unknown>, reason: RegExp) {
      const result = await client.callTool({ name, arguments: params })
      const first = result.content[0]
      assert.ok(result.isError && first?.type === 'text')
      assert.match(first.text, reason)
    },
  }
}
