import type { Project } from './project'

// Avoid loading SQLite and Drizzle on the CLI's normal stage and artifact path.
export async function trackProject(project: Pick<Project, 'root' | 'projectId' | 'title'>, digest?: string): Promise<{ warning?: string }> {
  try {
    const { rememberProject } = await import('./catalog')
    await rememberProject(project, digest)
    return {}
  }
  catch {
    // The mutation already committed. Never prompt the host to repeat it.
    return { warning: '未更新本机索引，可使用 project index 重新登记目录' }
  }
}

export async function indexProject(path: string) {
  return (await import('./catalog')).indexProject(path)
}

export async function listProjects(name?: string) {
  return (await import('./catalog')).listProjects({ name })
}
