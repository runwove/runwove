import type { HostManifest } from '@runwove/schema'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { stringify } from 'yaml'
import { publicationFieldError } from './publication'
import { localHome } from './registry'
import { fileInfo, loadWorkflow } from './workflow'

const instructions = `# 从主题到短文

## outline

围绕输入 topic，列出三个核心观点和文章结构。把提纲保存为项目内的「提纲.md」，以 outline 登记。
向用户展示提纲，等待确认。用户要求修改时只修订提纲并重新提交。

## write

基于已确认的提纲，按照 tone 的要求撰写短文。以 article 登记「短文.md」，上游为 outline。
用户确认后交付本机路径。如果主题或结构改变，先确认提纲的修改范围。
`

export function workflowName(path: string, name?: string) {
  const slug = basename(path).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-|-$/g, '')
  const id = name ?? (slug || 'my-workflow')
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id))
    throw new Error('工作流名称须以小写字母或数字开头，仅支持小写字母、数字、点、下划线和短横线，最多 80 个字符')
  return id
}

export async function initWorkflow(target: string, name?: string, metadata: Pick<HostManifest, 'author' | 'license'> = {}) {
  for (const field of ['author', 'license'] as const) {
    const value = metadata[field]
    if (value === undefined)
      continue
    const error = publicationFieldError(field, value)
    if (error)
      throw new Error(error)
  }
  if (metadata.license && (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(metadata.license) || [...metadata.license].length > 4096))
    throw new Error('license 须为不超过 4096 个字符的单行文本')
  const path = resolve(target)
  const manifest: HostManifest = {
    schemaVersion: 1,
    kind: 'workflow',
    name: workflowName(path, name),
    version: '0.1.0',
    author: metadata.author,
    license: metadata.license,
    title: '主题短文',
    description: '先确认提纲，再交付短文',
    runtime: { mode: 'host' },
    entry: './WORKFLOW.md',
    inputs: {
      topic: { type: 'string', title: '文章主题', required: true },
    },
    config: {
      tone: {
        type: 'string',
        title: '行文风格',
        scope: 'project',
        stage: 'write',
        default: '简洁自然',
      },
    },
    permissions: {
      filesystem: {
        read: ['project'],
        write: ['project'],
      },
    },
    artifacts: {
      outline: { type: 'markdown', title: '提纲', stage: 'outline' },
      article: { type: 'markdown', title: '短文', stage: 'write' },
    },
    outputs: {
      article: { type: 'file', artifact: 'article' },
    },
  }
  await mkdir(path, { recursive: true })
  const root = await realpath(path)
  if (await fileInfo(join(root, '.runwove', 'project.yaml')))
    throw new Error('请在独立的工作流源目录初始化，不能使用用户项目目录')
  const files = ['WORKFLOW.md', 'runwove.yaml']
  for (const file of files) {
    if (await fileInfo(join(root, file)))
      throw new Error(`${file} 已存在，不会覆盖`)
  }
  const temp = await mkdtemp(join(root, '.runwove-init-'))
  const published: string[] = []
  try {
    await writeFile(join(temp, 'runwove.yaml'), stringify(manifest))
    await writeFile(join(temp, 'WORKFLOW.md'), instructions)
    await loadWorkflow(temp)
    // Publish the manifest last. Never replace files created by another writer.
    for (const file of files) {
      await link(join(temp, file), join(root, file))
      published.push(file)
    }
    return { root, name: manifest.name, files }
  }
  catch (error) {
    for (const file of published) {
      const created = await fileInfo(join(temp, file))
      const current = await fileInfo(join(root, file))
      if (created && current && created.dev === current.dev && created.ino === current.ino)
        await rm(join(root, file))
    }
    throw error
  }
  finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function developmentWorkspace(source: string) {
  const root = await realpath(source)
  if (!(await stat(root)).isDirectory())
    throw new Error('dev 需要工作流源目录')
  if (await fileInfo(join(root, '.runwove', 'project.yaml')))
    throw new Error('不能调试用户项目目录，请选择工作流源目录')
  const key = createHash('sha256').update(root).digest('hex').slice(0, 20)
  return {
    root,
    home: join(localHome(), 'development', key),
  }
}
