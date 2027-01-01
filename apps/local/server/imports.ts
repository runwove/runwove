import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installWorkflow, prepareWorkflow } from '@runwove/runtime-local'

// Temporary sources are private to this process. The browser only sends a plan ID.
export function imports(root: string) {
  const plans = new Map<string, { file: string, clear: () => Promise<void> }>()
  let pending = 0

  async function preview(bytes?: ArrayBuffer) {
    if (plans.size + pending >= 4)
      throw new Error('请先关闭其他导入预览')
    pending++
    let dir: string | undefined
    try {
      let file = join(root, 'example.zip')
      if (bytes) {
        dir = await mkdtemp(join(tmpdir(), 'runwove-import-'))
        file = join(dir, 'workflow.zip')
        await writeFile(file, new Uint8Array(bytes), { mode: 0o600 })
      }
      const plan = await prepareWorkflow(file)
      const id = plan.planId
      if (!plans.has(id)) {
        const timer = setTimeout(() => void clear(), 600000).unref()
        async function clear() {
          clearTimeout(timer)
          plans.delete(id)
          if (dir)
            await rm(dir, { recursive: true, force: true })
        }
        plans.set(id, { file, clear })
      }
      return plan
    }
    catch (error) {
      if (dir)
        await rm(dir, { recursive: true, force: true })
      throw error
    }
    finally {
      pending--
    }
  }

  return {
    preview,
    async install(id: string) {
      const plan = plans.get(id)
      if (!plan)
        throw new Error('计划已失效，请重新预览')
      const installed = await installWorkflow(plan.file, id)
      await plan.clear()
      return installed
    },
    cancel: (id: string) => plans.get(id)?.clear(),
    dispose: () => Promise.all([
      ...plans.values(),
    ].map(p => p.clear())),
  }
}
