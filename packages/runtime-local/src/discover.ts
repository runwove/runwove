import { createHash } from 'node:crypto'
import { opendir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import semver from 'semver'
import { fileInfo } from './workflow'

// Only inspect known paths. Never walk a user's project, load its modules or run scripts.
const script = /^[a-z][\w-]{0,63}\.(?:[cm]?[jt]s|tsx|sh|py)$/i
const skill = /^[a-z][\w-]{0,63}$/i
const reserved = /^(?:constructor|prototype|nul|con|prn|aux|com\d|lpt\d|memory|history|private|secrets?)(?:\.|$)|^(?:sk-|ghp_)/i

async function entries(root: string, directory: string) {
  const path = join(root, directory)
  if (!(await fileInfo(path))?.isDirectory())
    return []
  const names: string[] = []
  for await (const entry of await opendir(path)) {
    if (names.length >= 512)
      throw new Error(`${directory} 条目过多，请选择更小的工程`)
    names.push(entry.name)
  }
  return names.sort()
}

export async function discoverProject(root: string) {
  const documents: string[] = []
  const skills: string[] = []
  const scripts: string[] = []
  const candidates = new Set<string>()
  const packageScripts: string[] = []
  const tools = new Set<string>()
  const fields = new Set<string>()
  const warnings = new Set<string>()
  const fingerprint = createHash('sha256')
  let remaining = 4 * 1024 * 1024
  let node: string | undefined
  let packageManager: string | undefined

  async function inspect(file: string) {
    const path = join(root, file)
    const stat = await fileInfo(path)
    if (!stat)
      return
    if (!stat.isFile() || stat.nlink > 1 || stat.size > 512 * 1024) {
      warnings.add('已跳过链接、特殊文件或超过 512 KiB 的文件')
      return
    }
    remaining -= stat.size
    if (remaining < 0)
      throw new Error('候选文件合计超过 4 MiB，请选择更小的工程')
    const content = await readFile(path)
    fingerprint.update(JSON.stringify([file, content.length])).update(content)
    return content.toString('utf8')
  }

  // Retain only identifier-shaped references. Never return source lines or values.
  function hints(content: string) {
    for (const match of content.matchAll(/\b(ffmpeg|ffprobe|python3|imagemagick|sox)\b/g))
      tools.add(match[0])
    for (const match of content.matchAll(/(?:\b(?:process|import\.meta)\.env\.|\bos\.(?:getenv\(|environ\[)["']|\$\{)([A-Z][A-Z0-9_]{1,63})\b/g)) {
      const key = match[1]!
      if (!/^(?:PATH|HOME|PWD|USER|SHELL|CI|NODE_ENV|RUNWOVE_.*)$/.test(key))
        fields.add(key)
      if (fields.size > 64)
        throw new Error('配置候选超过 64 项，请选择更小的工程')
    }
  }

  for (const file of ['AGENTS.md', 'CLAUDE.md', 'README.md']) {
    const content = await inspect(file)
    if (content !== undefined) {
      documents.push(file)
      hints(content)
    }
  }

  function entry(value: unknown) {
    if (typeof value !== 'string')
      return
    const path = value.replace(/^\.\//, '')
    const file = path.replace(/^(?:src|scripts|bin)\//, '')
    if (script.test(file) && !reserved.test(file))
      candidates.add(path)
  }

  const json = await inspect('package.json')
  if (json !== undefined) {
    documents.push('package.json')
    let pkg
    try {
      pkg = JSON.parse(json)
    }
    catch {
      throw new Error('无法解析 package.json')
    }
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))
      throw new Error('package.json 必须为对象')
    entry(pkg.main)
    if (pkg.bin && typeof pkg.bin === 'object') {
      for (const file of Object.values(pkg.bin))
        entry(file)
    }
    else {
      entry(pkg.bin)
    }
    const range = pkg.engines?.node
    if (typeof range === 'string' && /^[\dvxX<>=~^.*| -]{1,120}$/.test(range) && semver.validRange(range))
      node = range
    else if (range !== undefined)
      warnings.add('未采用无法识别的 Node.js 版本范围')
    if (typeof pkg.packageManager === 'string' && /^pnpm@\d+\.\d+\.\d+(?:\+sha\d+\.[a-f0-9]+)?$/.test(pkg.packageManager)) {
      const version = semver.valid(pkg.packageManager.slice(5))
      if (version)
        packageManager = `pnpm@${version}`
    }
    if (pkg.scripts && typeof pkg.scripts === 'object') {
      for (const key of Object.keys(pkg.scripts).sort()) {
        if (!/^[a-z][\w:-]{0,63}$/i.test(key) || reserved.test(key) || typeof pkg.scripts[key] !== 'string')
          continue
        packageScripts.push(key)
        hints(pkg.scripts[key])
        entry(/^(?:node|tsx|esno|python3|bash|sh)\s+(\S+)/.exec(pkg.scripts[key])?.[1])
      }
    }
  }

  for (const name of await entries(root, 'scripts'))
    entry(`scripts/${name}`)
  if (candidates.size + packageScripts.length > 128)
    throw new Error('候选脚本超过 128 个，请选择更小的工程')
  for (const path of [...candidates].sort()) {
    if (path.includes('/') && !(await fileInfo(join(root, path.split('/')[0]!)))?.isDirectory())
      continue
    const content = await inspect(path)
    if (content !== undefined) {
      scripts.push(path)
      hints(content)
    }
  }

  if ((await fileInfo(join(root, '.agents')))?.isDirectory()) {
    const seen = new Set<string>()
    for (const name of await entries(root, '.agents/skills')) {
      if (!skill.test(name) || reserved.test(name) || seen.has(name.toLowerCase())) {
        warnings.add('已跳过无效、保留或重名的技能目录')
        continue
      }
      const dir = `.agents/skills/${name}`
      if (!(await fileInfo(join(root, dir)))?.isDirectory())
        continue
      const content = await inspect(`${dir}/SKILL.md`)
      if (content !== undefined) {
        skills.push(name)
        seen.add(name.toLowerCase())
        hints(content)
      }
    }
  }
  if (skills.length > 32)
    throw new Error('技能超过 32 个，请选择更小的工程')
  if (!documents.length && !scripts.length && !skills.length)
    throw new Error('没有发现可导入的工程声明、脚本或技能，请检查目录或用 init 创建工作流')

  if (packageManager)
    warnings.add(`原工程使用 ${packageManager}，草稿未引入原工程的依赖和包管理器要求`)
  if (skills.length)
    warnings.add('技能只生成占位说明，请补充可分享的步骤或移除不用的技能')
  const found = {
    documents,
    skills,
    scripts,
    packageScripts,
    node,
    packageManager,
    tools: [...tools].sort(),
    fields: [...fields].sort(),
    warnings: [...warnings],
  }
  return {
    found,
    digest: fingerprint.digest('hex'),
  }
}
