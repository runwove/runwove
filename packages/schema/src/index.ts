import type { Field, HostManifest, View } from './manifest'
import { Buffer } from 'node:buffer'
import { Ajv } from 'ajv'
import semver from 'semver'
import { parseDocument } from 'yaml'
import { hostSchema, viewSchema } from './manifest'

export { hostSchema, viewSchema }
export type { Field, HostManifest, View }

const ajv = new Ajv({ ownProperties: true })
const validate = ajv.compile<HostManifest>(hostSchema)
const validateView = ajv.compile<View>(viewSchema)
export const maxManifestBytes = 256 * 1024

function fail(path: string, detail: string): never {
  throw new Error(`runwove.yaml ${path}: ${detail}`)
}

export function isPrivate(type: string): boolean {
  return ['secret', 'credential', 'provider'].includes(type)
}

export function checkValue(field: Field, value: unknown): boolean {
  const choices: readonly unknown[] | undefined = field.enum
  if (choices && !choices.includes(value))
    return false
  switch (field.type) {
    case 'integer':
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        && (field.type === 'number' || Number.isSafeInteger(value))
        && value >= (field.minimum ?? -Infinity) && value <= (field.maximum ?? Infinity)
    case 'array': return Array.isArray(value)
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value)
    case 'boolean': return typeof value === 'boolean'
    default: return typeof value === 'string' && !!value.trim()
  }
}

function checkConditions(manifest: HostManifest) {
  const config = manifest.config ?? {}
  const visited = new Set<string>()
  const active = new Set<string>()
  function visit(key: string) {
    if (active.has(key))
      fail(`config.${key}`, '循环条件')
    if (visited.has(key))
      return
    active.add(key)
    for (const ref of Object.keys(config[key]?.requiredWhen ?? {}))
      visit(ref)
    active.delete(key)
    visited.add(key)
  }

  const groups = {
    'config': config,
    'inputs': manifest.inputs,
    'requires.capabilities': manifest.requires?.capabilities,
  }
  for (const [group, entries] of Object.entries(groups)) {
    for (const [id, item] of Object.entries(entries ?? {})) {
      const path = `${group}.${id}`
      if ('type' in item) {
        if (item.required !== undefined && item.requiredWhen)
          fail(path, 'required 与 requiredWhen 不能并用')
        if (isPrivate(item.type) && (item.default !== undefined || item.enum))
          fail(path, '私密字段禁止默认值和枚举')
        if (item.default !== undefined && !checkValue(item, item.default))
          fail(path, '默认值不合法')
        if (item.minimum !== undefined && item.maximum !== undefined && item.minimum > item.maximum)
          fail(path, '取值范围不合法')
      }
      for (const [key, value] of Object.entries(item.requiredWhen ?? {})) {
        const target = config[key]
        if (!Object.hasOwn(config, key) || !target || isPrivate(target.type) || !checkValue(target, value))
          fail(path, `无效条件 requiredWhen.${key}`)
      }
    }
  }
  for (const key of Object.keys(config))
    visit(key)
}

function parseYaml(source: string, file: string): unknown {
  function invalid(message: string): never {
    throw new Error(`${file}: ${message}`)
  }
  if (Buffer.byteLength(source) > maxManifestBytes)
    invalid('清单过大')
  const doc = parseDocument(source, { prettyErrors: false, stringKeys: true })
  const issue = doc.errors[0] ?? doc.warnings[0]
  if (issue) {
    const prefix = source.slice(0, issue.pos[0])
    const line = prefix.split('\n').length
    const column = prefix.length - prefix.lastIndexOf('\n')
    invalid(`YAML ${issue.code} 第 ${line} 行，第 ${column} 列`)
  }
  return doc.toJS({ maxAliasCount: 0 }) as unknown
}

function checkStructure(data: unknown, file: string) {
  const stack = [
    { value: data, depth: 0 },
  ]
  while (stack.length) {
    const { value, depth } = stack.pop()!
    if (depth > 24)
      throw new Error(`${file}: 嵌套层数过多`)
    if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key))
          throw new Error(`${file}: 保留名称 ${key}`)
        stack.push({ value: child, depth: depth + 1 })
      }
    }
  }
}

export function parseManifest(source: string): HostManifest {
  return validateManifest(parseYaml(source, 'runwove.yaml'))
}

export function validateManifest(data: unknown): HostManifest {
  checkStructure(data, 'runwove.yaml')
  if (!validate(data)) {
    const e = validate.errors![0]!
    fail(e.instancePath || '/', `${e.message} ${e.params.additionalProperty ?? e.params.missingProperty ?? ''}`.trim())
  }
  if (data.version && !semver.valid(data.version))
    fail('version', '版本无效')
  if (data.environment?.node && !semver.validRange(data.environment.node))
    fail('environment.node', '版本范围无效')
  const manager = data.environment?.packageManager
  if (manager && (!manager.startsWith('pnpm@') || semver.valid(manager.slice(5)) !== manager.slice(5)))
    fail('environment.packageManager', '请使用 pnpm@精确版本')
  checkConditions(data)
  const capabilities = data.requires?.capabilities ?? {}
  for (const [name, cap] of Object.entries(capabilities)) {
    if (!semver.validRange(cap.version))
      fail(`requires.capabilities.${name}`, '版本范围无效')
    if (cap.tool && !Object.hasOwn(data.tools ?? {}, cap.tool))
      fail(`requires.capabilities.${name}.tool`, '工具未声明')
  }
  for (const name of data.permissions?.tools ?? []) {
    if (!Object.hasOwn(data.tools ?? {}, name))
      fail('permissions.tools', `未声明的工具 ${name}`)
  }
  for (const name of data.permissions?.capabilities ?? []) {
    if (!Object.hasOwn(capabilities, name))
      fail('permissions.capabilities', `未声明的能力 ${name}`)
  }
  for (const [key, output] of Object.entries(data.outputs ?? {})) {
    const artifact = data.artifacts?.[output.artifact]
    if (!Object.hasOwn(data.artifacts ?? {}, output.artifact) || !artifact || (output.type !== 'file' && output.type !== artifact.type))
      fail(`outputs.${key}.artifact`, '产物不存在或类型不匹配')
  }
  return data
}

export function parseView(source: string, file: string, manifest: HostManifest): View {
  const data = parseYaml(source, file)
  checkStructure(data, file)
  if (!validateView(data))
    throw new Error(`${file}: 界面结构无效 ${validateView.errors![0]!.instancePath}`)
  const fields = new Set<string>()
  for (const item of data.components) {
    if (item.type === 'preview') {
      const artifact = manifest.artifacts?.[item.artifact]
      if (!artifact || !['audio', 'video', 'image'].includes(artifact.type))
        throw new Error(`${file}: 请指定已声明的媒体产物 ${item.artifact}`)
      continue
    }
    const field = manifest.config?.[item.field]
    if (!field || field.requiredWhen || field.env || field.scope !== 'project' || isPrivate(field.type) || fields.has(item.field))
      throw new Error(`${file}: 配置字段不可绑定或重复 ${item.field}`)
    fields.add(item.field)
    const compatible = () => {
      switch (item.type) {
        case 'select': return !!field.enum?.length && field.enum.every(v => checkValue(field, v)) && [
          'number',
          'integer',
          'string',
          'boolean',
        ].includes(field.type)
        case 'toggle': return field.type === 'boolean' && !field.enum
        case 'slider': return ['number', 'integer'].includes(field.type) && !field.enum
          && field.minimum !== undefined && field.maximum !== undefined && field.minimum < field.maximum
          && (field.type !== 'integer' || [item.step, field.minimum, field.maximum].every(Number.isSafeInteger))
        case 'file': return field.type === 'file' && !field.enum && field.default === undefined
          && item.artifacts.every(id => Object.hasOwn(manifest.artifacts ?? {}, id))
        default: return field.type === 'string' && !field.enum
      }
    }
    if (!compatible())
      throw new Error(`${file}: 组件与配置不匹配 ${item.field}`)
  }
  return data
}
