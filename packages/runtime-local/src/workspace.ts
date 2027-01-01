import type { Options } from './doctor'
import type { Installation } from './registry'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createProject, openProject, readRun } from './project'
import { localHome, openInstalled } from './registry'
import { assignments, startVerifiedRun } from './run'

export async function createLocalRun(title: string, pin: Installation, options: Options) {
  if (typeof title !== 'string' || !/^[\p{L}\p{N} _，、-]{1,72}$/u.test(title) || !title.trim())
    throw new Error('项目名称仅支持文字、数字、空格、中文逗号、顿号、下划线和短横线')
  const workflow = await openInstalled(pin)
  // Validate the requested stage and values before reserving a project name.
  assignments(workflow, options)
  const folder = join(localHome(), 'projects')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if (!(await lstat(folder)).isDirectory())
    throw new Error('项目根目录无效')
  const path = join(folder, title.trim())
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'EEXIST')
      throw new Error('已有同名项目，请更换名称')
    throw error
  })
  await createProject(path)
  return {
    ...await startVerifiedRun(path, pin, workflow, options),
    root: path,
  }
}

// A host can select one existing project at launch. A tool argument never selects a directory.
export async function projectScope(path?: string) {
  const single = path === undefined
    ? undefined
    : await openProject(path)
  const home = localHome()
  async function search(query?: string) {
    if (single) {
      const project = await openProject(single.root)
      if (project.projectId !== single.projectId || project.root !== single.root)
        throw new Error('指定项目已被替换，请重新连接')
      const { title, projectId, root } = project
      if (query && query !== title && query !== projectId)
        return []
      const digest = (await readRun(project))?.workflow.digest ?? null
      return [
        {
          title,
          projectId,
          root,
          digest,
          available: true,
        },
      ]
    }
    await mkdir(home, { recursive: true, mode: 0o700 })
    const parent = join(await realpath(home), 'projects')
    const { listProjects } = await import('./catalog')
    return (await listProjects({ parent, name: query })).filter(row => row.available)
  }
  async function resolve(id: string) {
    const rows = (await search(id)).filter(row => row.projectId === id)
    if (rows.length !== 1)
      throw new Error('当前范围内没有唯一匹配的项目')
    return rows[0]!.root
  }
  return { search, resolve, allowCreate: !single }
}
