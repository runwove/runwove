import type { HostManifest } from '@runwove/schema'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseManifest } from '@runwove/schema'
import { stringify } from 'yaml'
import { workflowName } from './author'
import { discoverProject } from './discover'
import { fileInfo, loadWorkflow } from './workflow'

interface ImportOptions {
  name?: string
  output?: string
  allow?: string
}

type Findings = Awaited<ReturnType<typeof discoverProject>>['found']

function draft(name: string, found: Findings) {
  const skills = Object.fromEntries(found.skills.map(id => [id, `skills/${id}/SKILL.md`]))
  const config: HostManifest['config'] = {}
  for (const key of found.fields) {
    // An unknown variable may carry a credential. Never infer values or read process.env.
    const ordinary = /^(?:LANGUAGE|LOCALE|VOICE_ID|VOICE_SPEED|FPS|ASPECT_RATIO|OUTPUT_FORMAT|RESOLUTION)$/.test(key)
    config[key] = {
      type: ordinary ? 'string' : 'secret',
      title: key,
      scope: 'project',
      required: false,
    }
  }
  const manifest: HostManifest = {
    schemaVersion: 1,
    kind: 'workflow',
    name,
    version: '0.1.0',
    runtime: { mode: 'host' },
    entry: './WORKFLOW.md',
    inputs: {
      goal: { type: 'string', title: '任务目标', required: true },
    },
    config: found.fields.length ? config : undefined,
    skills: found.skills.length ? skills : undefined,
    environment: {
      node: found.node,
      tools: found.tools.map(tool => ({ name: tool, required: false })),
    },
    permissions: {
      filesystem: {
        read: ['project'],
        write: ['project'],
      },
    },
    artifacts: {
      plan: { type: 'markdown', title: '执行方案', stage: 'plan' },
      result: { type: 'markdown', title: '交付说明', stage: 'deliver' },
    },
    outputs: {
      result: { type: 'file', artifact: 'result' },
    },
  }
  const yaml = stringify(manifest)
  parseManifest(yaml)
  const files: Record<string, string> = {
    'runwove.yaml': yaml,
    'WORKFLOW.md': `# ${name}

## plan

根据用户提供的 goal 整理目标、已有材料、限制和交付标准。只追问会影响执行的缺项。
${found.skills.length
  ? `按需读取已声明的技能（${found.skills.join('、')}），与用户核对适用范围。\n`
  : ''}将方案写入项目内的「执行方案.md」，以 plan 登记，在当前会话展示并等待确认。

## deliver

按已确认的方案完成任务。遇到缺失的工具、权限或凭据时，先说明缺口，等待用户处理。
逐项对照交付标准，将结果和仍需核对的事项写入「交付说明.md」，以 result 登记，关联已审的 plan。
在会话中展示交付内容并等待审阅。
`,
  }
  for (const [id, path] of Object.entries(skills)) {
    files[path] = `# ${id}

此技能的专业步骤尚待作者补充。需要此技能时请暂停，说明缺少的方法，不推测原工程的操作。
`
  }
  return files
}

async function unused(path: string) {
  if (await fileInfo(path))
    throw new Error('输出路径已存在，请指定新的工作流源目录')
}

export async function importWorkflow(source: string, options: ImportOptions = {}) {
  const input = resolve(source)
  if (!source || !(await fileInfo(input))?.isDirectory())
    throw new Error('请选择本机工程目录，不支持链接')
  const root = await realpath(input)
  if (await fileInfo(join(root, 'runwove.yaml')))
    throw new Error('已有工作流清单，请使用 validate 或 dev')
  if (await fileInfo(join(root, '.runwove')))
    throw new Error('请使用独立工程，不能导入含有 .runwove 的本机项目')
  const name = workflowName(root, options.name)
  const output = resolve(options.output ?? `${root}-workflow`)
  const parent = await realpath(dirname(output))
  const destination = join(parent, basename(output))
  const offset = relative(root, destination)
  if (!isAbsolute(offset) && offset !== '..' && !offset.startsWith(`..${sep}`))
    throw new Error('草稿必须保存在原工程之外')
  await unused(destination)

  const { found, digest } = await discoverProject(root)
  const files = draft(name, found)
  const plan = {
    operation: 'import',
    source: root,
    destination,
    name,
    found,
    files,
    scriptsExecuted: false,
    network: false,
  }
  const planId = createHash('sha256').update(JSON.stringify([plan, digest])).digest('hex')
  if (options.allow === undefined)
    return { ...plan, planId, saved: false }
  if (options.allow !== planId)
    throw new Error('工程或导入计划已变化，请重新预览后确认')

  const temp = await mkdtemp(join(parent, '.runwove-import-'))
  try {
    for (const [file, text] of Object.entries(files)) {
      const path = join(temp, file)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, text, { flag: 'wx', mode: 0o600 })
    }
    await loadWorkflow(temp)
    await unused(destination)
    await rename(temp, destination)
    return { ...plan, planId, saved: true }
  }
  finally {
    await rm(temp, { recursive: true, force: true })
  }
}
