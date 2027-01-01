import { spawnSync } from 'node:child_process'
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

it('returns machine-readable diagnostics and distinct exit codes', () => {
  const missing = cli('validate', 'missing-directory')
  expect(missing.status).toBe(1)
  expect(JSON.parse(missing.stderr)).toHaveProperty('error')
  const invalid = cli('doctor', 'examples/video-production')
  expect(invalid.status).toBe(2)
  expect(JSON.parse(invalid.stdout).ready).toBe(false)
  const ok = cli('doctor', 'examples/video-production', '--input', 'topic=Flash Share')
  expect(ok.status).toBe(0)
  expect(JSON.parse(ok.stdout).ready).toBe(true)
})
