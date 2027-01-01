import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Only accept the official Markdown files for this CLI revision, including offline installs.
const revision = 'eed3ea5cb4911ebcff6a74d349ea689319705ded'
const files = {
  'SKILL.md': 'a5ad5af1ac5e261d9dd3c3c2f6a4cad25c38237d22755a5eac1560d57ee7af5b',
  'references/local-cli.md': 'e86894b39158bdbfab4e7cd512cd52163c832471a1179123ab1a335f5d14c69c',
  'references/local-mcp.md': 'e97900ba0e909fc49d9f56328fb6419d7a8c55ed657dae8ed85460ce18bc30df',
}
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

async function download(name: string) {
  const url = `https://api.github.com/repos/runwove/skills/contents/skills/runwove/${name}?ref=${revision}`
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/vnd.github.raw+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok || !response.body)
      throw new Error('下载失败')
    let data = ''
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      data += chunk
      if (data.length > limit)
        throw new Error('技能文件过大')
    }
    return data
  }
  catch {
    throw new Error(`无法下载官方技能 ${name}，请检查 GitHub 连接或用 --source 提供 runwove/skills@${revision} 的 skills/runwove 目录`)
  }
}

async function skillFiles(source?: string) {
  if (source && (!(await inspect(source))?.isDirectory() || !(await inspect(join(source, 'references')))?.isDirectory()))
    throw new Error('需要包含 references 的本地技能目录，不支持符号链接')
  return Promise.all(Object.entries(files).map(async ([name, hash]) => {
    const raw = source
      ? await read(join(source, name))
      : await download(name)
    const text = raw.replaceAll('\r\n', '\n')
    if (createHash('sha256').update(text).digest('hex') !== hash)
      throw new Error(`官方技能校验失败 ${name}，需要 runwove/skills@${revision}`)
    return { name, text }
  }))
}

export async function copySkill(destination: string, source?: string) {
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
    await copySkill(temp, source)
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
