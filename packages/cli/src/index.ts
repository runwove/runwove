import process from 'node:process'
import { parseArgs } from 'node:util'

const help = `Runwove · 本地工作流

  runwove install <目录或 ZIP>          校验并安装本地工作流
  runwove list                          列出已安装工作流
  runwove pack <目录> --output <文件>   打包工作流 ZIP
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
      output: { type: 'string' },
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
  if (positionals.length > 2 || ![
    'validate',
    'doctor',
    'list',
    'install',
    'pack',
  ].includes(command)) {
    throw new Error('命令或参数无效，使用 runwove --help 查看用法')
  }
  const local = await import('@runwove/runtime-local')
  if (command === 'list') {
    const items = await local.listWorkflows()
    console.log(values.json
      ? JSON.stringify(items)
      : items.map(p => `${p.name}@${p.version}  ${p.digest.slice(0, 12)}`).join('\n') || '未安装工作流')
    return
  }
  if (command === 'install') {
    if (!positionals[1])
      throw new Error('请提供目录或 ZIP')
    const result = await local.installWorkflow(source)
    console.log(values.json
      ? JSON.stringify(result)
      : `${result.reused ? '复用' : '已安装'} ${result.name}@${result.version} · ${result.files.length} 个文件`)
    return
  }
  if (command === 'pack') {
    if (!values.output)
      throw new Error('请用 --output 指定 ZIP 文件')
    const result = await local.packWorkflow(source, values.output)
    console.log(values.json
      ? JSON.stringify(result)
      : [result.path, ...result.files].join('\n'))
    return
  }
  const workflow = source.startsWith('local:')
    ? await local.openInstalled(await local.findInstalled(source.slice(6)))
    : await local.loadWorkflow(source)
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
  const report = await local.diagnose(workflow, {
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
