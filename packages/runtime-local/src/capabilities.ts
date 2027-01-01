import type { HostManifest } from '@runwove/schema'
import semver from 'semver'

export const archiveCapability = 'archive.create'

export function resolveCapability(manifest: HostManifest, alias: string) {
  const requirement = manifest.requires?.capabilities?.[alias]
  if (!requirement || !Object.hasOwn(manifest.requires?.capabilities ?? {}, alias))
    throw new Error('清单未声明此能力')
  if (!manifest.permissions?.capabilities?.includes(alias))
    return { reason: '缺少能力权限声明' }
  const id = requirement.capability ?? alias
  if (id === archiveCapability && !requirement.tool) {
    const io = manifest.permissions.filesystem
    if (!io?.read?.includes('project') || !io.write?.includes('project'))
      return { reason: '需要项目内读写权限声明' }
    if (semver.satisfies('1.0.0', requirement.version) && !requirement.features?.length)
      return { tool: 'builtin:zip', version: '1.0.0' }
  }
  return {
    reason: `尚未绑定 ${id} ${requirement.version} ${requirement.features?.join(', ') ?? ''}`.trim(),
  }
}
