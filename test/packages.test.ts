import { expect, it } from 'vitest'
import { checkWorkspace } from '../scripts/packages'

function workspace(version = '0.1.0') {
  return [
    'runwove-monorepo',
    'runwove-local',
    'runwove',
    '@runwove/schema',
    '@runwove/mcp',
    '@runwove/runtime-local',
  ].map(name => ({ name, version, private: name === 'runwove-monorepo' || name === 'runwove-local' }))
}

it('permits local previews but refuses placeholder or unrelated release tags', () => {
  expect(checkWorkspace(workspace('0.0.0'))).toBe('0.0.0')
  expect(() => checkWorkspace(workspace('0.0.0'), 'v0.0.0')).toThrow(/placeholder/)
  expect(() => checkWorkspace(workspace(), 'v0.2.0')).toThrow(/tag/)
  expect(checkWorkspace(workspace('0.1.0-beta.1'), 'v0.1.0-beta.1')).toBe('0.1.0-beta.1')
})

it('blocks unintended public packages and unsynchronized versions', () => {
  const packages = workspace()
  packages[1]!.private = false
  expect(() => checkWorkspace(packages)).toThrow(/public package set/)
  packages[1]!.private = true
  packages[2]!.version = '0.2.0'
  expect(() => checkWorkspace(packages)).toThrow(/Version mismatch/)
})
