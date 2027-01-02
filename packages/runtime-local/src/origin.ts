import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { localFile } from './workflow'

export interface RegistrySource {
  origin: string
  author: string
}

export interface Installation {
  name: string
  version: string
  digest: string
  registry?: RegistrySource
}

export function validOrigin(origin: string) {
  try {
    const url = new URL(origin)
    return url.origin === origin && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
  }
  catch {
    return false
  }
}

export function namespace(source?: RegistrySource) {
  if (source === undefined)
    return 'local'
  if (!validOrigin(source?.origin) || typeof source.author !== 'string' || !/^[a-z][a-z0-9-]{2,31}$/.test(source.author))
    throw new Error('注册中心来源或作者无效')
  return createHash('sha256').update(JSON.stringify([source.origin, source.author])).digest('hex')
}

export function installationRef(pin: Installation) {
  return `${pin.name}@${pin.version}~${namespace(pin.registry)}`
}

// Keep the installation receipt outside the package. Never take provenance from
// a manifest, a ZIP entry or a source.json adjacent to an arbitrary import.
export async function readSource(home: string, folder: string, pin: Installation) {
  const path = await localFile(home, `${folder}/source.json`, 8192)
  const record = JSON.parse(await readFile(path, 'utf8'))
  if (record?.name !== pin.name || record.version !== pin.version || record.digest !== pin.digest)
    throw new Error('安装来源记录与工作流不符')
  if (record.origin === 'local' && record.registry === undefined)
    return
  if (record.origin !== 'registry' || !record.registry)
    throw new Error('无效的安装来源记录')
  const { origin, author }: RegistrySource = record.registry
  namespace({ origin, author })
  return { origin, author }
}

export async function retainedSource(home: string, source: string, pin: Installation) {
  const path = resolve(source)
  const id = basename(dirname(path))
  if (!/^[a-f0-9-]{36}$/.test(id) || dirname(path) !== join(home, 'uninstalled', id))
    return
  if (basename(path) !== pin.digest)
    throw new Error('离线恢复包内容已改变')
  return readSource(home, `uninstalled/${id}`, pin)
}
