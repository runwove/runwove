import { checkValue } from '@runwove/schema'
import { currentArtifacts, currentDigest } from './artifacts'
import { artifactSource } from './history'
import { openProject, projectRun } from './project'
import { openInstalled } from './registry'
import { updateRun } from './run'

export async function openView(project: string, id: string) {
  const ctx = await openProject(project)
  const run = await projectRun(ctx)
  const workflow = await openInstalled(run.workflow)
  const view = workflow.views.get(id)
  if (!view || view.stage !== run.stage || run.status !== 'active')
    throw new Error('当前运行阶段没有此界面，请重新读取 status')

  const { projectId, runId, requestId, revision } = run
  const artifacts = currentArtifacts(run)
  const controls = view.components.map((item) => {
    if (item.type === 'preview') {
      const artifact = artifacts.find(a => a.id === item.artifact)
      return { ...item, label: workflow.manifest.artifacts![item.artifact]!.title, mime: artifact?.mimeType }
    }
    const field = workflow.manifest.config![item.field]!
    const choices = item.type === 'file'
      ? artifacts.filter(a => a.status === 'approved' && item.artifacts.includes(a.id)).map(a => a.path)
      : field.enum
    const value = Object.hasOwn(run.config, item.field)
      ? run.config[item.field]
      : undefined
    const allowed: readonly unknown[] | undefined = choices
    return {
      ...item,
      label: item.label ?? field.title,
      choices,
      minimum: field.minimum,
      maximum: field.maximum,
      required: field.required,
      value: item.type === 'file' && !allowed?.includes(value)
        ? undefined
        : value,
    }
  })
  const editable = controls.some(c => c.type !== 'preview')
  if (editable && artifacts.some(a => a.status === 'pending'))
    throw new Error('请先在工作台审阅待审产物，再修改配置')

  async function media(key: string) {
    const item = artifacts.find(a => a.id === key)
    if (!item || !controls.some(c => c.type === 'preview' && c.artifact === key))
      throw new Error('此界面未获准预览该产物')
    const current = await projectRun(await openProject(ctx.root))
    if (current.runId !== runId || current.revision !== revision || current.projectId !== projectId)
      throw new Error('项目状态已变化，请重新打开界面')
    return artifactSource(ctx.root, key, item.revision, runId)
  }

  async function submit(input: unknown) {
    if (!editable || !input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('界面提交无效')
    const values = Object.entries(input)
    if (values.some(([key]) => !controls.some(c => c.type !== 'preview' && c.field === key)))
      throw new Error('不能修改界面以外的字段')
    const config: Record<string, unknown> = Object.create(null)
    for (const item of controls) {
      if (item.type === 'preview')
        continue
      const key = item.field
      const value = Object.hasOwn(input, key)
        ? (input as Record<string, unknown>)[key]
        : item.value
      if (!item.required && (value === undefined || (value === '' && item.value === undefined)))
        continue
      const field = workflow.manifest.config![key]!
      const choices: readonly unknown[] | undefined = item.choices
      if (!checkValue(field, value) || (choices && !choices.includes(value)))
        throw new Error(`${item.label} 的取值无效`)
      if (item.type === 'slider') {
        const units = (Number(value) - field.minimum!) / item.step
        if (!Number.isSafeInteger(Math.round(units)) || Math.abs(units - Math.round(units)) > 1e-8)
          throw new Error(`${item.label} 不符合滑块步长`)
      }
      if (item.type === 'file') {
        const file = artifacts.find(a => a.path === value && a.status === 'approved' && item.artifacts.includes(a.id))
        if (!file || await currentDigest(ctx, file.path) !== file.digest)
          throw new Error('选中的文件已变化，请重新审阅')
      }
      config[key] = value
    }
    const state = await updateRun(ctx.root, {
      projectId,
      runId,
      requestId,
      revision,
      action: {
        type: 'configure',
        options: { config },
      },
    })
    return { revision: state.revision }
  }

  return {
    info: {
      title: view.title,
      workflow: run.workflow.name,
      version: run.workflow.version,
      controls,
      editable,
    },
    media,
    submit,
  }
}
