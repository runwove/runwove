import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { expect, it } from 'vitest'

function cli(...args: string[]) {
  return spawnSync(process.execPath, [
    'node_modules/esno/esno.js',
    'packages/cli/src/index.ts',
    ...args,
    '--json',
  ], { encoding: 'utf8' })
}

it('requires a project and one unambiguous recovery source', () => {
  for (const args of [
    ['restore', '--registry'],
    [
      'restore',
      '--project',
      '.',
      '--source',
      'example.zip',
      '--registry',
    ],
    ['install', 'example.zip', '--registry'],
  ]) {
    const result = cli(...args)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stderr).error).toContain('restore')
  }
})

it('reports unavailable workflow sources on stderr with exit code 1', () => {
  const missing = cli('validate', 'missing-directory')
  expect(missing.status).toBe(1)
  expect(JSON.parse(missing.stderr)).toHaveProperty('error')
})

it('reports blocking diagnostics on stdout with exit code 2', () => {
  const invalid = cli('doctor', 'examples/video-production')
  expect(invalid.status).toBe(2)
  expect(JSON.parse(invalid.stdout).ready).toBe(false)
})

it('reports missing publication fields offline and rejects write or comparison options', () => {
  const args = ['publish', 'examples/video-production', '--check']
  const result = cli(...args)
  expect(result.status).toBe(2)
  expect(JSON.parse(result.stdout)).toMatchObject({
    ready: false,
    zipBytes: null,
    findings: [
      { field: 'author' },
      { field: 'license' },
    ],
  })
  for (const extra of ['--allow=unexpected', '--compare', '--output=archive.zip']) {
    const invalid = cli(...args, extra)
    expect(invalid.status).toBe(1)
    expect(invalid.stderr).toContain('publish <源目录> --check')
  }
})

it('accepts a topic containing spaces and exits successfully', () => {
  const ok = cli('doctor', 'examples/video-production', '--input', 'topic=Flash Share')
  expect(ok.status).toBe(0)
  expect(JSON.parse(ok.stdout).ready).toBe(true)
})

it('reports the installed CLI version without opening the workbench', () => {
  const { version } = JSON.parse(readFileSync('packages/cli/package.json', 'utf8'))
  const result = cli('-v')
  expect(result.status).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({ version })
})

it('only inspects installed packages and never ignores a misplaced digest', () => {
  const invalid = cli('inspect', 'examples/video-production')
  expect(invalid.status).toBe(1)
  expect(invalid.stderr).toContain('inspect local:')
  const misplaced = cli('run', 'examples/video-production', '--digest', '0'.repeat(64), '--allow', 'test')
  expect(misplaced.status).toBe(1)
  expect(misplaced.stderr).toContain('--digest')
})

it('refuses credential arguments before starting a local provider page', () => {
  const result = cli('provider', 'add', 'minimax', '--config', 'key=test-placeholder')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('请勿在命令行提供密钥')
  expect(result.stdout + result.stderr).not.toContain('test-placeholder')
})

it.each(['--no-open', '--allow=plan', '--config=text=raw'])('rejects noninteractive provider approval via %s', (extra) => {
  const result = cli('provider', 'sample', 'speech.synthesize', 'voicePreview', '--from', 'script', '--line', '1', '--project', 'missing-directory', '--revision', '1', '--request', 'test-id', extra)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('本机页面确认')
  expect(result.stdout).toBe('')
})

it('requires local review for receipt reconciliation', () => {
  const result = cli('provider', 'reconcile', '--project', 'missing-directory', '--revision', '1', '--request', 'test-id', '--allow=plan')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('本机页面确认')
  expect(result.stdout).toBe('')
})
