import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { skillPaths } from '../packages/cli/src/setup'
import current from '../packages/cli/src/skill-lock.json' with { type: 'json' }

const [, , revision, repo = '../skills'] = process.argv
if (!revision || !/^[0-9a-f]{40}$/.test(revision) || process.argv.length > 4)
  throw new Error('用法 pnpm skill:sync <技能仓库完整提交 SHA> [本地仓库路径]')

const folder = 'packages/cli/skill'
const lock = 'packages/cli/src/skill-lock.json'
function git(root: string, ...args: string[]) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 65536 })
}

if (git('.', 'status', '--porcelain', '--', folder, lock))
  throw new Error('入口技能快照或版本记录有本地改动，请先核对')
if (git(repo, 'cat-file', '-t', revision).trim() !== 'commit')
  throw new Error('需要指定技能仓库的提交')

// Read every reviewed blob before writing. Ignore the checkout and any extra files.
const files: Record<string, string> = {}
const entries = skillPaths.map((name) => {
  const path = `skills/runwove/${name}`
  if (!git(repo, 'ls-tree', revision, '--', path).startsWith('100644 blob '))
    throw new Error(`缺少常规文档 ${path}`)
  const text = git(repo, 'cat-file', 'blob', `${revision}:${path}`).replaceAll('\r\n', '\n')
  if (!text.trim())
    throw new Error(`技能文档为空 ${path}`)
  files[name] = createHash('sha256').update(text).digest('hex')
  return { name, text }
})
for (const { name, text } of entries)
  await writeFile(join(folder, name), text)
const previous = [
  { revision: current.revision, files: current.files },
  ...current.previous,
].filter(entry => entry.revision !== revision)
await writeFile(lock, `${JSON.stringify({ revision, files, previous }, null, 2)}\n`)
console.log(`已同步 runwove/skills@${revision}，请核对 git diff 并执行 pnpm check`)
