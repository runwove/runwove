import type { HostManifest } from '@runwove/schema'
import type { ToolPin } from './project'
import type { Installation } from './registry'
import type { SpeechAdapter } from './speech'
import semver from 'semver'

export const archiveCapability = 'archive.create'

// One offer per tool, model and capability. The caller supplies effective model
// features and opaque connection IDs, never credentials or package-supplied code.
export interface ToolOffer extends ToolPin {
  features: readonly string[]
}

export interface ToolScope {
  projectId: string
  workflow: Installation
  toolPins?: Record<string, ToolPin>
}

export interface ToolAccess {
  offers: readonly ToolOffer[]
  speech?: SpeechAdapter
  isAuthorized: (scope: Pick<ToolScope, 'projectId' | 'workflow'>, alias: string, offer: ToolPin) => boolean
}

export interface ToolSelection {
  offer: ToolPin
  isAuthorized: (manifest: HostManifest, alias: string, offer: ToolOffer) => boolean
}

type Resolution = {
  candidates: readonly ToolOffer[]
} & (
  | { tool: string, version: string, reason?: never }
  | { tool?: never, version?: never, reason: string }
)

const builtins: readonly ToolOffer[] = [
  Object.freeze({
    tool: 'builtin:zip',
    version: '1.0.0',
    digest: 'builtin:zip@1.0.0',
    capability: archiveCapability,
    contract: '1.0.0',
    features: Object.freeze([]),
  }),
]

export function sameBinding(a: ToolPin, b: ToolPin) {
  return a.tool === b.tool && a.version === b.version && a.digest === b.digest
    && a.model === b.model && a.connection === b.connection
    && a.capability === b.capability && a.contract === b.contract && a.alias === b.alias
}

export function resolveCapability(manifest: HostManifest, alias: string, offers = builtins, selection?: ToolSelection): Resolution {
  const requirement = manifest.requires?.capabilities?.[alias]
  if (!requirement || !Object.hasOwn(manifest.requires?.capabilities ?? {}, alias))
    throw new Error('清单未声明此能力')
  const unavailable = (reason: string, candidates: readonly ToolOffer[] = []) => ({ reason, candidates })
  if (!manifest.permissions?.capabilities?.includes(alias))
    return unavailable('缺少能力权限声明')
  if (requirement.tool && !manifest.permissions.tools?.includes(requirement.tool))
    return unavailable('缺少指定工具权限声明')
  const id = requirement.capability ?? alias
  if (id === archiveCapability) {
    const io = manifest.permissions.filesystem
    if (!io?.read?.includes('project') || !io.write?.includes('project'))
      return unavailable('需要项目内读写权限声明')
  }
  const range = new semver.Range(requirement.version)
  const features = requirement.features ?? []
  const candidates = offers.filter(offer =>
    offer.capability === id && offer.alias === requirement.tool
    && range.test(offer.contract)
    && features.every(feature => offer.features.includes(feature)))
  if (!candidates.length && selection)
    return unavailable('原绑定不可用，请检查实现和模型特性')
  if (!candidates.length)
    return unavailable(`尚未绑定 ${id} ${requirement.version} ${requirement.features?.join(', ') ?? ''}`.trim())
  // A recommendation cannot authorize a provider or replace a missing binding.
  const match = selection
    ? candidates.find(candidate => sameBinding(candidate, selection.offer))
    : candidates.length === 1 && builtins.includes(candidates[0]!)
      ? candidates[0]
      : undefined
  if (!match)
    return unavailable(selection ? '原绑定不可用，请重新选择' : '请选择兼容的工具并授权', candidates)
  if (selection && !selection.isAuthorized(manifest, alias, match))
    return unavailable('请为当前工作流授权所选工具和连接', candidates)
  return { tool: match.tool, version: match.version, candidates }
}

// Project state and host responses only contain public binding identifiers.
export function pinTool(offer: ToolPin): ToolPin {
  const { tool, version, digest, capability, contract, model, connection, alias } = offer
  return {
    tool,
    version,
    digest,
    capability,
    contract,
    model,
    connection,
    alias,
  }
}

export function projectCapability(manifest: HostManifest, alias: string, run: ToolScope, access?: ToolAccess, pin = run.toolPins?.[alias]) {
  const requirement = manifest.requires?.capabilities?.[alias]
  if (!Object.hasOwn(manifest.requires?.capabilities ?? {}, alias) || !requirement)
    throw new Error('清单未声明此能力')
  // Never substitute another implementation for the built-in delivery tool.
  if ((requirement.capability ?? alias) === archiveCapability)
    return resolveCapability(manifest, alias)
  return resolveCapability(manifest, alias, access?.offers ?? [], pin
    ? {
        offer: pin,
        isAuthorized: (_, key, candidate) => access?.isAuthorized({
          projectId: run.projectId,
          workflow: run.workflow,
        }, key, pinTool(candidate)) === true,
      }
    : undefined)
}
