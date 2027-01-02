import type { Project } from './project'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { eq, or } from 'drizzle-orm'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { drizzle } from 'drizzle-orm/sqlite-proxy'
import { installationRef } from './origin'
import { openProject, readRun } from './project'
import { localHome } from './registry'

const projects = sqliteTable('projects', {
  root: text().primaryKey(),
  projectId: text().notNull(),
  title: text().notNull(),
  digest: text(),
})

async function withCatalog<T>(query: (db: ReturnType<typeof drizzle>) => Promise<T>) {
  const folder = join(localHome(), 'runs')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const file = new DatabaseSync(join(folder, 'projects.sqlite'), { timeout: 1500 })
  try {
    file.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        root TEXT PRIMARY KEY NOT NULL, projectId TEXT NOT NULL, title TEXT NOT NULL, digest TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS by_title ON projects(title);
      CREATE INDEX IF NOT EXISTS by_id ON projects(projectId);
      CREATE INDEX IF NOT EXISTS by_digest ON projects(digest);
    `)
    // The index only uses Drizzle's run and all operations.
    const db = drizzle(async (sql, params, method) => {
      const statement = file.prepare(sql)
      if (method === 'run') {
        statement.run(...params)
        return { rows: [] }
      }
      if (method !== 'all')
        throw new Error('不支持的索引操作')
      statement.setReturnArrays(true)
      return {
        rows: statement.all(...params),
      }
    })
    return await query(db)
  }
  finally {
    file.close()
  }
}

export async function rememberProject({ root, projectId, title }: Pick<Project, 'root' | 'projectId' | 'title'>, digest?: string) {
  const data = {
    root,
    projectId,
    title,
    digest: digest ?? null,
  }
  await withCatalog(db => db.insert(projects).values(data).onConflictDoUpdate({ target: projects.root, set: data }).run())
  return data
}

export async function indexProject(path: string) {
  const ctx = await openProject(path)
  return rememberProject(ctx, (await readRun(ctx))?.workflow.digest)
}

export async function listProjects(filter: { name?: string, digest?: string, parent?: string, ref?: string } = {}) {
  const where = filter.digest
    ? eq(projects.digest, filter.digest)
    : filter.name
      ? or(eq(projects.title, filter.name), eq(projects.projectId, filter.name))
      : undefined
  const rows = await withCatalog(db => db.select().from(projects).where(where).orderBy(projects.title, projects.root).all())
  const matches = []
  for (const row of rows) {
    if (filter.parent && dirname(row.root) !== filter.parent)
      continue
    const project = await openProject(row.root).catch(() => undefined)
    const available = project?.projectId === row.projectId && project.root === row.root
    if (filter.ref && available && project) {
      const run = await readRun(project)
      if (run && installationRef(run.workflow) !== filter.ref)
        continue
    }
    matches.push({ ...row, available })
  }
  return matches
}
