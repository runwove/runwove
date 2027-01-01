import process from 'node:process'
import { parseArgs } from 'node:util'

const help = `Runwove · 本地工作流

  runwove validate [目录或 runwove.yaml]  校验 Host 清单与文件引用
  runwove doctor [目录] [--stage ID]    检查当前阶段和后续缺项

  --input key=value   提供普通输入，可重复
  --config key=value  覆盖普通配置，可重复
  --json              输出结构化结果
  --help              查看用法`

function fields(entries: string[] = []) {
  const result: Record<string, unknown> = Object.create(null)
  for (const arg of entries) {
    const i = arg.indexOf('=')
    const key = arg.slice(0, i)
    if (i < 1 || Object.hasOwn(result, key))
      throw new Error('请使用不重复的 key=value')
    const raw = arg.slice(i + 1)
    try {
      result[key] = JSON.parse(raw)
    }
    catch {
      result[key] = raw
    }
  }
  return result
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      stage: { type: 'string' },
      config: { type: 'string', multiple: true },
      input: { type: 'string', multiple: true },
    },
  })
  const [command, source = '.'] = positionals
  if (values.help || !command) {
    console.log(help)
    return
  }
  if (positionals.length > 2 || !['validate', 'doctor'].includes(command))
    throw new Error('命令或参数无效，使用 runwove --help 查看用法')
  const { diagnose, loadWorkflow } = await import('@runwove/runtime-local')
  const workflow = await loadWorkflow(source)
  if (command === 'validate') {
    const result = {
      name: workflow.manifest.name,
      version: workflow.manifest.version,
      stages: [
        ...workflow.stages.keys(),
      ],
    }
    console.log(values.json
      ? JSON.stringify(result)
      : `✓ ${result.name} · ${result.stages.join(' → ')}`)
    return
  }
  const report = await diagnose(workflow, {
    stage: values.stage,
    inputs: fields(values.input),
    config: fields(values.config),
  })
  if (!report.ready)
    process.exitCode = 2
  if (values.json) {
    console.log(JSON.stringify(report))
    return
  }
  console.log(`${report.name} · ${report.stage} · ${report.ready ? '当前阶段已就绪' : '需要补充'}`)
  for (const item of report.findings)
    console.log(`[${item.severity}] ${item.stage ?? '*'} ${item.field} · ${item.message}`)
}

main().catch((error: Error) => {
  console.error(process.argv.includes('--json')
    ? JSON.stringify({ error: error.message })
    : error.message)
  process.exitCode = 1
})
