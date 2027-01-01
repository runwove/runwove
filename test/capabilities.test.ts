import type { ToolOffer, ToolSelection } from '@runwove/runtime-local'
import { loadWorkflow, resolveCapability } from '@runwove/runtime-local'
import { expect, it } from 'vitest'

const speech = 'speech.synthesize'
const mock: ToolOffer = {
  tool: 'mock:voice',
  version: '3.0.0',
  digest: 'mock-v3',
  capability: speech,
  contract: '1.2.0',
  model: 'test-model',
  connection: 'test-account',
  features: ['custom-voice', 'word-timestamps'],
}

it('filters on the contract and model features before any recommendation or selection', async () => {
  const { manifest } = await loadWorkflow('examples/video-production')
  const recommended = {
    ...mock,
    tool: '@runwove/minimax-speech',
    features: ['custom-voice'],
  }
  const incomplete = [
    recommended,
    { ...mock, contract: '2.0.0' },
    { ...mock, capability: 'speech.clone' },
    { ...mock, alias: 'other' },
  ]
  const missing = resolveCapability(manifest, speech, incomplete)
  expect(missing.candidates).toEqual([])
  expect(missing.reason).toContain('word-timestamps')
  const found = resolveCapability(manifest, speech, [...incomplete, mock])
  expect(found.candidates).toEqual([mock])
  expect(found.tool).toBeUndefined()
  expect(resolveCapability(manifest, speech, [mock], {
    offer: mock,
    isAuthorized: () => true,
  }).tool).toBe(mock.tool)
})

it('does not transfer authorization across workflows or silently rebind a changed provider', async () => {
  const { manifest } = await loadWorkflow('examples/video-production')
  const alternate = { ...mock, tool: 'mock:alternative' }
  const offers = [alternate, mock]
  const approved: ToolSelection = {
    offer: mock,
    isAuthorized: (workflow, alias, offer) => workflow === manifest && alias === speech && offer.connection === mock.connection,
  }
  expect(resolveCapability(manifest, speech, offers, approved).tool).toBe(mock.tool)
  const denied = resolveCapability({ ...manifest, name: 'other' }, speech, offers, approved)
  expect(denied.reason).toContain('授权')
  expect(denied.tool).toBeUndefined()
  for (const replacement of [
    { ...mock, version: '3.0.1' },
    { ...mock, connection: 'another-account' },
    { ...mock, model: 'another-model' },
    { ...mock, digest: 'replaced' },
    { ...mock, contract: '1.3.0' },
  ]) {
    const result = resolveCapability(manifest, speech, [replacement, alternate], approved)
    expect(result.reason).toContain('原绑定不可用')
    expect(result.tool).toBeUndefined()
  }
  expect(resolveCapability(manifest, speech, offers, approved).tool).toBe(mock.tool)
})

it('enforces explicit alias and tool permission for bundled implementations', async () => {
  const { manifest } = await loadWorkflow('examples/video-production')
  const requirement = manifest.requires!.capabilities![speech]!
  requirement.tool = 'studio'
  const studio = { ...mock, alias: 'studio' }
  const offers = [studio, mock]
  expect(resolveCapability(manifest, speech, offers).reason).toContain('工具权限')
  manifest.permissions!.tools = ['studio']
  expect(resolveCapability(manifest, speech, offers).candidates).toEqual([studio])
  manifest.permissions!.capabilities = []
  expect(resolveCapability(manifest, speech, offers).candidates).toEqual([])
})
