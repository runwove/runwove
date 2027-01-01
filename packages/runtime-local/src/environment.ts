import type { Installation } from './registry'
import type { Workflow } from './workflow'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import lockfile from 'proper-lockfile'
import { dependencyInputs } from './lock'
import { findInstalled, localHome, openInstalled } from './registry'
import { fileInfo, localFile } from './workflow'

const execute = promisify(execFile)
const registry = 'https://registry.npmjs.org/'
type Inputs = Awaited<ReturnType<typeof dependencyInputs>>

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function location(pin: Installation, inputs: Inputs) {
  const key = digest([
    1,
    process.platform,
    process.arch,
    process.version,
    inputs,
  ])
  return join(localHome(), 'environments', pin.digest, key)
}

async function executable() {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir))
      continue
    try {
      const path = await realpath(join(dir, process.platform === 'win32'
        ? 'pnpm.exe'
        : 'pnpm'))
      await access(path, constants.X_OK)
      const info = await fileInfo(path)
      if (info?.isFile()) {
        return {
          binary: path,
          binaryId: digest([
            info.dev,
            info.ino,
            info.ctimeMs,
            info.size,
          ]),
        }
      }
    }
    catch { /* Try the next absolute PATH entry. */ }
  }
  throw new Error('请在 PATH 中提供 pnpm 12 可执行文件')
}

// Hash regular files in bounded chunks. Never recurse through pnpm links.
async function fingerprint(root: string) {
  const hash = createHash('sha256')
  let entries = 0
  let bytes = 0
  async function visit(path: string) {
    const info = await fileInfo(path)
    bytes += info?.size ?? 0
    if (!info || ++entries > 30000 || bytes > 512 * 1024 * 1024)
      throw new Error('依赖文件缺失或超过本机环境限制')
    const name = relative(root, path)
    hash.update(JSON.stringify([
      name,
      info.mode,
      info.isFile()
        ? info.size
        : 0,
    ]))
    if (info.isDirectory()) {
      for (const item of (await readdir(path)).sort())
        await visit(join(path, item))
    }
    else if (info.isFile()) {
      if (info.size < 128 * 1024) {
        hash.update(await readFile(path))
      }
      else {
        for await (const chunk of createReadStream(path))
          hash.update(chunk)
      }
    }
    else if (info.isSymbolicLink() && path !== root) {
      const target = relative(root, await realpath(path))
      const link = await readlink(path)
      if (isAbsolute(link) || isAbsolute(target) || target === '..' || target.startsWith(`..${sep}`))
        throw new Error('依赖链接越界')
      hash.update(JSON.stringify(link))
    }
    else {
      throw new Error('不支持的依赖文件类型')
    }
  }
  await visit(root)
  return hash.digest('hex')
}

async function ensureDirectory(base: string, create = false) {
  let directory = localHome()
  for (const part of relative(directory, base).split(sep)) {
    directory = join(directory, part)
    if (create) {
      await mkdir(directory, { mode: 0o700 }).catch((error) => {
        if (error.code !== 'EEXIST')
          throw error
      })
    }
    const info = await fileInfo(directory)
    if (!info)
      return false
    if (!info.isDirectory())
      throw new Error('依赖目录不能是链接或普通文件')
  }
  return true
}

async function cached(base: string) {
  if (!await ensureDirectory(base))
    return
  try {
    const receipt = await localFile(base, 'current.json', 1024)
    const { id, hash, version } = JSON.parse(await readFile(receipt, 'utf8'))
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || typeof version !== 'string' || !/^12\.\d+\.\d+$/.test(version))
      return
    const root = join(base, id)
    if ((await fileInfo(root))?.isDirectory() && await fingerprint(root) === hash)
      return { root, version }
  }
  catch { /* A partial or changed environment is never ready. */ }
}

export async function checkEnvironment(workflow: Workflow) {
  const inputs = await dependencyInputs(workflow)
  if (workflow.installation)
    return cached(location(workflow.installation, inputs))
}

async function install(base: string, binary: string, inputs: Inputs) {
  const temp = await mkdtemp(join(base, '.prepare-'))
  const id = randomUUID()
  const root = join(base, id)
  const cwd = join(temp, 'project')
  const env = {
    CI: 'true',
    HOME: temp,
    USERPROFILE: temp,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    PATH: dirname(process.execPath),
    SystemRoot: process.env.SystemRoot,
    COREPACK_ENABLE_NETWORK: '0',
  }
  try {
    await mkdir(cwd)
    const options = {
      cwd,
      env,
      timeout: 120000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }
    await writeFile(join(cwd, 'package.json'), inputs.manifest)
    await writeFile(join(cwd, 'pnpm-lock.yaml'), inputs.lock)
    const flags = ['--ignore-pnpmfile', '--ignore-workspace']
    const version = await execute(binary, ['--version', ...flags], options)
      .then(result => result.stdout.trim(), () => '')
    if (!/^12\.\d+\.\d+$/.test(version) || (inputs.manager && `pnpm@${version}` !== inputs.manager))
      throw new Error(`需要 ${inputs.manager ?? 'pnpm 12'}，请检查本机 PATH`)
    try {
      await execute(binary, [
        'install',
        '--frozen-lockfile',
        '--ignore-scripts',
        ...flags,
        '--registry',
        registry,
        '--store-dir',
        join(temp, 'store'),
        '--config.fetch-retries=0',
      ], options)
    }
    catch {
      throw new Error('pnpm 准备失败，请检查网络、依赖锁和包完整性。原环境已保留')
    }
    if (!(await fileInfo(join(cwd, 'node_modules')))?.isDirectory())
      throw new Error('pnpm 未生成依赖目录')
    const hash = await fingerprint(cwd)
    await writeFile(join(temp, 'receipt'), JSON.stringify({ id, hash, version }))
    await rename(cwd, root)
    await rename(join(temp, 'receipt'), join(base, 'current.json'))
    return { root, version }
  }
  finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function prepareEnvironment(ref: string, allow?: string) {
  const pin = await findInstalled(ref)
  const workflow = await openInstalled(pin)
  const inputs = await dependencyInputs(workflow)
  const base = location(pin, inputs)
  const ready = await cached(base)
  if (ready)
    return { ready: true as const, reused: true, environment: ready }
  const previous = await fileInfo(join(base, 'current.json'))
  const plan = {
    operation: 'prepare',
    workflow: pin,
    stage: workflow.manifest.dependencies?.packages?.stage,
    manager: inputs.manager ?? 'pnpm 12',
    ...await executable(),
    previous: previous
      ? digest([previous.ino, previous.ctimeMs])
      : undefined,
    destination: base,
    registry,
    modules: inputs.modules,
    scripts: false,
  }
  const planId = digest(plan)
  if (allow === undefined)
    return { ready: false as const, ...plan, planId }
  if (allow !== planId)
    throw new Error('依赖计划不匹配，请重新预览并确认')
  await ensureDirectory(base, true)
  const release = await lockfile.lock(base, { retries: 0 }).catch(() => {
    throw new Error('暂时无法锁定依赖目录，请稍后重试')
  })
  try {
    const existing = await cached(base)
    return {
      ready: true as const,
      reused: !!existing,
      environment: existing ?? await install(base, plan.binary, inputs),
    }
  }
  finally {
    await release()
  }
}
