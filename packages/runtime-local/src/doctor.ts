import type { Field } from '@runwove/schema'
import type { ToolAccess, ToolScope } from './capabilities'
import type { ToolPin } from './project'
import type { Workflow } from './workflow'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { checkValue, isPrivate } from '@runwove/schema'
import semver from 'semver'
import { archiveCapability, pinTool, projectCapability, resolveCapability } from './capabilities'

export interface Options {
  stage?: string
  inputs?: Record<string, unknown>
  config?: Record<string, unknown>
}

export interface Finding {
  field: string
  message: string
  stage?: string
  severity: 'blocking' | 'later' | 'optional'
}

// Check executable presence without launching commands named by a workflow.
async function installed(command: string) {
  if (!/^[\w.-]+$/.test(command))
    return false
  const extensions = process.platform === 'win32'
    ? ['.exe', '.cmd', '.bat']
    : ['']
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir))
      continue
    for (const ext of extensions) {
      const path = join(dir, command + ext)
      try {
        await access(path, constants.X_OK)
        if ((await stat(path)).isFile())
          return true
      }
      catch { /* Continue searching PATH. */ }
    }
  }
  return false
}

export function resolveValues(fields: Record<string, Field> = {}, values: Record<string, unknown> = {}) {
  const resolved: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(values)) {
    const field = fields[key]
    if (!Object.hasOwn(fields, key) || !field)
      throw new Error(`未声明的字段 ${key}`)
    if (isPrivate(field.type))
      throw new Error(`${key} 请通过本地凭据管理配置，禁止在命令行传入`)
    if (!checkValue(field, values[key]))
      throw new Error(`字段取值不合法 ${key}`)
  }
  for (const [id, field] of Object.entries(fields)) {
    const value = Object.hasOwn(values, id)
      ? values[id]
      : field.default
    if (value !== undefined)
      resolved[id] = value
  }
  return resolved
}

export async function diagnose(workflow: Workflow, options: Options = {}, context?: { run: ToolScope, access?: ToolAccess }) {
  const { manifest: m, stages } = workflow
  const stage = options.stage ?? stages.keys().next().value
  if (!stage || !stages.has(stage))
    throw new Error(`未知阶段 ${stage}`)
  const config = resolveValues(m.config, options.config)
  const inputs = resolveValues(m.inputs, options.inputs)
  const findings: Finding[] = []
  function report(field: string, message: string, at?: string, optional = false) {
    findings.push({
      field,
      message,
      stage: at,
      severity: optional
        ? 'optional'
        : at && at !== stage
          ? 'later'
          : 'blocking',
    })
  }
  const meets = (when: Record<string, unknown>) => Object.entries(when).every(([key, value]) => config[key] === value)
  for (const [group, fields, values] of [
    ['inputs', m.inputs, inputs],
    ['config', m.config, config],
  ] as const) {
    for (const [key, field] of Object.entries(fields ?? {})) {
      const required = field.requiredWhen
        ? meets(field.requiredWhen)
        : field.required
      if (required && values[key] === undefined)
        report(`${group}.${key}`, `缺少${field.title}`, field.stage)
    }
  }
  const env = m.environment
  if (env?.node && !semver.satisfies(process.version, env.node))
    report('environment.node', `需要 Node.js ${env.node}`)
  const checked = new Map<string, boolean>()
  for (const tool of env?.tools ?? []) {
    if (!checked.has(tool.name))
      checked.set(tool.name, await installed(tool.name))
    if (!checked.get(tool.name))
      report(`environment.tools.${tool.name}`, '未在 PATH 找到工具', tool.stage, tool.required === false)
  }
  const packages = m.dependencies?.packages
  if (env?.packageManager && !packages) {
    const version = process.env.npm_config_user_agent?.match(/^pnpm\/([^ ]+)/)?.[1]
    if (!await installed('pnpm'))
      report('environment.packageManager', `未在 PATH 找到 ${env.packageManager}`)
    else if (!version || `pnpm@${version}` !== env.packageManager)
      report('environment.packageManager', `需要 ${env.packageManager}，当前启动器版本${version ?? '未知'}`)
  }
  let environment
  if (packages) {
    const { checkEnvironment } = await import('./environment')
    try {
      environment = await checkEnvironment(workflow)
      if (!environment)
        report('dependencies.packages', '依赖环境缺失或已变化，请为已安装版本预览 prepare 计划', packages.stage)
    }
    catch (error) {
      report('dependencies.packages', error instanceof Error
        ? error.message
        : '无法检查依赖环境', packages.stage)
    }
  }
  const candidates: Record<string, ToolPin[]> = Object.create(null)
  const bindings: Record<string, string> = Object.create(null)
  for (const [alias, cap] of Object.entries(m.requires?.capabilities ?? {})) {
    if (cap.requiredWhen && !meets(cap.requiredWhen))
      continue
    const binding = context
      ? projectCapability(m, alias, context.run, context.access)
      : resolveCapability(m, alias)
    if ((cap.capability ?? alias) !== archiveCapability && binding.candidates.length)
      candidates[alias] = binding.candidates.map(pinTool)
    if (binding.tool)
      bindings[alias] = binding.tool
    else
      report(`requires.capabilities.${alias}`, binding.reason!, cap.stage)
  }
  return {
    name: m.name,
    stage,
    ready: !findings.some(item => item.severity === 'blocking'),
    findings,
    environment,
    bindings,
    candidates,
  }
}
