import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import lock from './skill-lock.json' with { type: 'json' }

// The pinned snapshot is shipped with the CLI. Setup never downloads host instructions.
const { revision, files } = lock
export const skillPaths = ['SKILL.md', 'references/local-cli.md', 'references/local-mcp.md'] as const
const limit = 65536

async function inspect(path: string) {
  try {
    return await lstat(path)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
}

async function read(path: string) {
  const info = await inspect(path)
  if (!info?.isFile() || info.size > limit)
    throw new Error(`技能文件缺失、过大或为链接 ${path}`)
  return readFile(path, 'utf8')
}

export async function skillFiles(source: string) {
  if (!(await inspect(source))?.isDirectory() || !(await inspect(join(source, 'references')))?.isDirectory())
    throw new Error('需要包含 references 的本地技能目录，不支持符号链接')
  return Promise.all(skillPaths.map(async (name) => {
    const text = (await read(join(source, name))).replaceAll('\r\n', '\n')
    if (createHash('sha256').update(text).digest('hex') !== files[name])
      throw new Error(`官方技能校验失败 ${name}，需要 runwove/skills@${revision}`)
    return { name, text }
  }))
}

async function copySkill(destination: string, source: string) {
  const entries = await skillFiles(source)
  await mkdir(join(destination, 'references'), { recursive: true, mode: 0o700 })
  for (const { name, text } of entries)
    await writeFile(join(destination, name), text, { flag: 'wx', mode: 0o600 })
}

export async function setupSkill(root: string, source?: string) {
  const cli = join(root, 'bin/runwove.mjs')
  if (!(await inspect(cli))?.isFile() || !(await inspect(join(root, 'dist/index.mjs')))?.isFile())
    throw new Error('请先安装或构建 Runwove CLI')
  const base = join(homedir(), '.agents')
  const parent = join(base, 'skills')
  const target = join(parent, 'runwove')
  const launcher = `import ${JSON.stringify(pathToFileURL(cli).href)}\n`
  const info = { directory: target, revision, cli }

  for (const dir of [base, parent]) {
    const stat = await inspect(dir)
    if (stat && !stat.isDirectory())
      throw new Error(`无法安装技能，目录是链接或文件 ${dir}`)
  }
  if (await inspect(target)) {
    try {
      await skillFiles(target)
      if ((await inspect(join(target, 'scripts')))?.isDirectory()
        && await read(join(target, 'scripts/runwove.mjs')) === launcher) {
        return { ...info, status: 'ready' }
      }
    }
    catch {
      // A user-managed or modified skill must never be overwritten.
    }
    throw new Error(`已有不同的 Runwove 技能或 CLI 路径。请先将 ${target} 移出技能目录备份，再重新安装`)
  }

  await mkdir(parent, { recursive: true, mode: 0o700 })
  // Stage outside the skills directory so hosts cannot discover a partial install.
  const temp = await mkdtemp(join(base, '.runwove-'))
  try {
    await copySkill(temp, source ?? join(root, 'skill'))
    await mkdir(join(temp, 'scripts'), { mode: 0o700 })
    await writeFile(join(temp, 'scripts/runwove.mjs'), launcher, { flag: 'wx', mode: 0o600 })
    if (await inspect(target))
      throw new Error('技能目录已变化，请重新核对')
    await rename(temp, target)
    return { ...info, status: 'installed' }
  }
  finally {
    await rm(temp, { recursive: true, force: true })
  }
}
