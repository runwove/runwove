import type { HostManifest, View } from '@runwove/schema'
import type { Installation } from './registry'
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { maxManifestBytes, parseManifest, parseView } from '@runwove/schema'

export const maxSkillBytes = 256 * 1024

export interface Workflow {
  installation?: Installation
  root: string
  manifest: HostManifest
  stages: Map<string, string>
  views: Map<string, View>
}

export function relativePath(path: string): string {
  const clean = path.replace(/^\.\//, '')
  if (/[\\:\p{Cc}]/u.test(clean) || clean.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part)))
    throw new Error(`不安全的相对路径 ${path}`)
  return clean
}

export async function fileInfo(path: string) {
  try {
    return await lstat(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
}

export async function localFile(root: string, path: string, maxBytes = Infinity) {
  const parts = relativePath(path).split('/')
  let file = root
  for (const [i, part] of parts.entries()) {
    file = join(file, part)
    const info = await lstat(file)
    if (i < parts.length - 1
      ? !info.isDirectory()
      : !info.isFile()) {
      throw new Error(`不允许链接或特殊文件 ${path}`)
    }
    if (i === parts.length - 1 && info.size > maxBytes)
      throw new Error(`文件过大 ${path}`)
  }
  return file
}

function splitStages(markdown: string) {
  const stages = new Map<string, string>()
  let stage = ''
  let lines: string[] = []
  let fence = ''
  function save() {
    if (!stage)
      return
    const text = lines.join('\n').trim()
    if (!text)
      throw new Error(`阶段缺少说明 ${stage}`)
    stages.set(stage, text)
  }
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && (!fence || marker.startsWith(fence)))
      fence = fence ? '' : marker
    if (fence || !line.startsWith('## ')) {
      lines.push(line)
      continue
    }
    save()
    stage = line.slice(3).trim()
    if (!/^[a-z][\w-]{0,79}$/i.test(stage) || stages.has(stage))
      throw new Error(`无效或重复的阶段 ID ${stage}`)
    lines = []
  }
  save()
  if (!stages.size)
    throw new Error('入口缺少 ## stageId 阶段标题')
  return stages
}

export async function readManifest(root: string) {
  const path = await localFile(root, 'runwove.yaml', maxManifestBytes)
  return parseManifest(await readFile(path, 'utf8'))
}

export async function loadWorkflow(source: string): Promise<Workflow> {
  const input = resolve(source)
  const directory = (await stat(input)).isDirectory()
  if (!directory && basename(input) !== 'runwove.yaml')
    throw new Error('请选择工作流目录或 runwove.yaml')
  const root = await realpath(directory
    ? input
    : dirname(input))
  const manifest = await readManifest(root)
  const entry = await localFile(root, manifest.entry, 1024 * 1024)
  const stages = splitStages(await readFile(entry, 'utf8'))
  const packages = manifest.dependencies?.packages
  const refs = new Set([
    ...Object.values(manifest.skills ?? {}),
    ...Object.values(manifest.resources ?? {}),
    ...Object.values(manifest.tools ?? {}).map(tool => tool.entry),
    ...packages
      ? [packages.manifest, packages.lockfile]
      : [],
  ])
  for (const ref of refs)
    await localFile(root, ref)
  for (const group of [
    packages
      ? [packages]
      : [],
    manifest.environment?.tools,
    manifest.requires?.capabilities,
    manifest.config,
    manifest.inputs,
    manifest.artifacts,
  ]) {
    for (const item of Object.values(group ?? {})) {
      if (item.stage && !stages.has(item.stage))
        throw new Error(`runwove.yaml 引用了未知阶段 ${item.stage}`)
    }
  }
  const views = new Map<string, View>()
  for (const [id, ref] of Object.entries(manifest.views ?? {})) {
    const source = await localFile(root, ref, 32 * 1024)
    const view = parseView(await readFile(source, 'utf8'), ref, manifest)
    if (!stages.has(view.stage))
      throw new Error(`${ref} 引用了未知阶段 ${view.stage}`)
    views.set(id, view)
  }
  return { root, manifest, stages, views }
}
