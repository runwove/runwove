import type { Action, Options } from '@runwove/runtime-local'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const help = `Runwove · 本地工作流

  runwove [--port 端口]                打开本机设置与辅助工具
  runwove setup [--source 技能目录]    为当前用户离线安装 CLI 自带的 Runwove Skill
  runwove setup --upgrade              备份并更新未改动的官方技能或切换 CLI 位置
  runwove view <ID> [--no-open]       临时打开当前阶段的交互界面
  runwove import [工程] [--output 新目录]  预览工作流草稿，确认后附加 --allow 计划ID
  runwove init [目录] [--name 名称] [--author 账号名] [--license 许可]  创建本地 Host 模板
  runwove dev [目录] [--once]          打开调试工作台，或检查一次后退出
  runwove mcp [--project 目录]          启动本地 MCP 服务，可用 --source 指定待导入包
  runwove install builtin:video-production  预览 CLI 内置视频工作流
  runwove install <目录或 ZIP>          预览安装，确认后附加 --allow 计划ID
  runwove login <注册中心来源>         在浏览器核对本次登录
  runwove whoami | logout             查看或撤销当前工作台登录
  runwove publish <源目录> --check     离线检查发布字段、文件和上传包大小，无需登录
  runwove publish <源目录> [--compare]  本机预览，--compare 联网对比本人最高稳定版，确认后附加 --allow 计划ID
  runwove submissions [分页偏移]       列出当前作者的提交、审核进度和分发统计
  runwove submission <版本链接>        查看本人固定版本的审核反馈和分发统计
  runwove catalog [分页偏移] [--author 账号名] [--match 查找词]  浏览已发布版本，按完整标题、包名或名称@版本查找
  runwove subscribe <版本链接>         预览固定版本订阅和推荐稳定版，确认后附加 --allow 计划ID
  runwove unsubscribe <版本链接>       预览取消固定版本订阅，确认后附加 --allow 计划ID
  runwove updates [分页偏移]           查找订阅工作流的稳定版更新
  runwove compare cloud:<原版本ID> cloud:<目标版本ID>  查看权限、清单和文件变化
  runwove subscriptions [分页偏移]     列出当前账号已订阅的可下载版本
  runwove subscriptions --match <查找词> [分页偏移]  按标题、名称或名称@版本精确查找订阅
  runwove subscriptions --revoked [分页偏移]  只查本人已下架的订阅，可加 --match
  runwove unsubscribe <版本链接> --revoked  预览移除已下架的订阅，确认后附加 --allow 计划ID
  runwove install <版本链接>           下载并预览已订阅版本，确认后附加 --allow 计划ID
  runwove install cloud:<版本ID>       按当前注册中心的固定版本 ID 预览安装
  runwove prepare <名称@版本>           预览依赖环境，确认后附加 --allow 计划ID
  runwove uninstall <名称@版本>         预览卸载，确认后附加 --allow 计划ID
  runwove provider add minimax          临时打开本机连接页，仅在浏览器中填写密钥
  runwove provider bind <能力> <连接ID>  请求本机确认项目授权，需 --project --revision --request
  runwove provider sample <能力> <产物ID> 预览单次试音，另需 --from 文稿ID --line 行号 [--start 起点 --length 长度]
  runwove provider reconcile           核对未决试音，不重发，需 --project --revision --request
  runwove provider list                查看本机服务连接和凭据可用状态
  runwove list [标题或名称@版本]        列出本机工作流，可按标题、名称或名称@版本精确查找
  同名时用 list --json 返回的 ref 替代名称@版本，保留 local: 前缀。
  runwove inspect <local:名称@版本>     校验已安装包并查看清单、阶段和摘要
  runwove pack <目录> --check          检查待打包文件，显示清单与摘要
  runwove pack <目录> --output <文件>   打包工作流 ZIP，可加 --allow <摘要> 锁定已检查内容
  runwove validate [目录或 runwove.yaml]  校验 Host 清单与文件引用
  runwove doctor [目录] [--stage ID]    检查当前阶段和后续缺项

  runwove project create <目录>         建立本地项目
  runwove project list [名称或 ID]      查找已登记的项目
  runwove project index <目录>          重新登记已存在的项目
  runwove history                       列出当前和归档运行 ID
  runwove artifact list [--run ID]      列出运行中的产物修订
  runwove artifact repair <ID> --at N   预览补回缺失的工作文件或快照，确认后附加 --allow 计划ID
  runwove artifact show <ID> --at N     读快照，可加 --run ID 或 --output 文件名
  runwove artifact impact <ID>          预览改稿对已审产物的影响
  runwove run <local:名称@版本>         在项目中新建运行，可用 --digest 锁定已核对的摘要
  runwove restore --project 目录       离线检查项目原包，优先预览卸载保留的副本
    [--registry | --source 原包路径]    从原订阅或本地包预览恢复，确认后附加 --allow 计划ID
  runwove status [目录] [--verify]      查看当前任务，可校验产物
  runwove skill <别名>                  读取当前工作流的技能
  runwove stage <阶段>                  切换工作阶段
  runwove configure                     补充 --input 或 --config
  runwove submit <产物ID> <相对路径>    登记产物，可重复 --from 上游ID
  runwove bundle <产物ID> --from ID    预览归档，确认后附加 --allow 计划ID
  runwove approve | reject <意见>      确认或退回当前待审版本
  runwove pause | resume | cancel | finish
  runwove memory list | resolve         读取单一范围或合并偏好
  runwove memory get <名称>             读取单条偏好及其 etag
  runwove memory set <名称> <内容>      明确保存经验
  runwove memory remove <名称>          删除对应经验

  --if-match 摘要      仅在 memory get 返回的 etag 仍匹配时保存或删除
  --scope 范围         project（默认）/ group / workflow / user
  --group 名称         指定要读取或编辑的项目组

  --project 目录       默认当前目录
  --revision N         修改运行时必填，取自 status
  --request ID         修改运行时必填，取自 status.requestId
  --input key=value   提供普通输入，可重复
  --config key=value  覆盖普通配置，可重复
  --json              输出结构化结果
  --version, -v       显示 CLI 版本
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

function actionFor(command: string, args: string[], options: Options, from?: string[]): Action {
  const [first, second] = args
  switch (command) {
    case 'approve':
    case 'cancel':
    case 'finish':
    case 'pause':
    case 'resume':
      if (!args.length)
        return { type: command }
      break
    case 'stage':
      if (first && args.length === 1)
        return { type: command, stage: first }
      break
    case 'reject':
      if (first?.trim() && args.length === 1)
        return { type: command, feedback: first }
      break
    case 'submit':
      if (first && second && args.length === 2) {
        return {
          type: command,
          id: first,
          path: second,
          from,
        }
      }
      break
    case 'configure':
      if (!args.length && (Object.keys(options.inputs ?? {}).length || Object.keys(options.config ?? {}).length))
        return { type: command, options }
  }
  throw new Error('命令或参数无效，使用 runwove --help 查看用法')
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'help': { type: 'boolean', short: 'h' },
      'version': { type: 'boolean', short: 'v' },
      'json': { type: 'boolean' },
      'port': { type: 'string' },
      'check': { type: 'boolean' },
      'compare': { type: 'boolean' },
      'once': { type: 'boolean' },
      'no-open': { type: 'boolean' },
      'name': { type: 'string' },
      'author': { type: 'string', multiple: true },
      'license': { type: 'string', multiple: true },
      'match': { type: 'string', multiple: true },
      'revoked': { type: 'boolean' },
      'output': { type: 'string' },
      'stage': { type: 'string' },
      'project': { type: 'string' },
      'registry': { type: 'boolean' },
      'source': { type: 'string' },
      'run': { type: 'string' },
      'at': { type: 'string' },
      'line': { type: 'string' },
      'start': { type: 'string' },
      'length': { type: 'string' },
      'scope': { type: 'string' },
      'if-match': { type: 'string', multiple: true },
      'group': { type: 'string' },
      'request': { type: 'string' },
      'revision': { type: 'string' },
      'verify': { type: 'boolean' },
      'allow': { type: 'string' },
      'digest': { type: 'string' },
      'upgrade': { type: 'boolean' },
      'from': { type: 'string', multiple: true },
      'config': { type: 'string', multiple: true },
      'input': { type: 'string', multiple: true },
    },
  })
  const [command, source = '.'] = positionals
  if (values.version) {
    const { readFile } = await import('node:fs/promises')
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    console.log(values.json
      ? JSON.stringify({ version })
      : version)
    return
  }
  if (values.help) {
    console.log(help)
    return
  }
  const ifMatch = values['if-match']
  if (ifMatch && (command !== 'memory' || (source !== 'set' && source !== 'remove') || ifMatch.length !== 1 || !/^[a-f0-9]{64}$/.test(ifMatch[0]!)))
    throw new Error('--if-match 仅用于 memory set 或 remove，请指定一次 memory get 返回的 etag')
  if (values.license && (command !== 'init' || values.license.length !== 1))
    throw new Error('--license 仅用于 init，且只能指定一次')
  if (values.author && ((command !== 'init' && command !== 'catalog') || values.author.length !== 1))
    throw new Error('--author 仅用于 init 或 catalog，且只能指定一次')
  if (values.match && ((command !== 'subscriptions' && command !== 'catalog') || values.match.length !== 1))
    throw new Error('--match 仅用于 subscriptions 或 catalog，且只能指定一次')
  if (values.compare && command !== 'publish')
    throw new Error('--compare 仅用于 publish')
  if (values.revoked && command !== 'subscriptions' && command !== 'unsubscribe')
    throw new Error('--revoked 仅用于 subscriptions 和 unsubscribe')
  if (command === 'restore') {
    if (positionals.length !== 1 || !values.project || values.source === '' || values.allow === ''
      || (values.source && values.registry)
      || Object.keys(values).some(key => ![
        'project',
        'source',
        'registry',
        'allow',
        'json',
      ].includes(key))) {
      throw new Error('用法 runwove restore --project 目录 [--registry | --source 原包路径] [--allow 计划ID] [--json]')
    }
    const { restore } = await import('./restore')
    console.log(JSON.stringify(await restore(values.project, values), null, values.json ? 0 : 2))
    return
  }
  if (values.registry)
    throw new Error('--registry 仅用于 restore')
  if (values.check && command !== 'pack' && command !== 'publish')
    throw new Error('--check 仅用于 pack 或 publish')
  if (command === 'publish' && values.check
    && (positionals.length !== 2 || !source || Object.keys(values).some(key => key !== 'check' && key !== 'json'))) {
    throw new Error('用法 runwove publish <源目录> --check [--json]')
  }
  if (values.upgrade && command !== 'setup')
    throw new Error('--upgrade 仅用于 setup')
  if (values.digest !== undefined && (command !== 'run' || !source.startsWith('local:') || !/^[a-f0-9]{64}$/.test(values.digest)))
    throw new Error('请用 run local:名称@版本 --digest 指定已核对的 64 位十六进制摘要')
  if (command === 'login' || command === 'logout' || command === 'whoami') {
    const opening = command === 'login'
    if (positionals.length !== (opening ? 2 : 1)
      || Object.keys(values).some(key => key !== 'json' && !(opening && key === 'no-open'))) {
      throw new Error('请使用 login <注册中心来源>、whoami 或 logout，不要传递凭据')
    }
    const { login, logout } = await import('./login')
    if (opening) {
      const { openBrowser } = await import('./web')
      const controller = new AbortController()
      const result = await login(source, (url, code) => {
        const manual = values['no-open']
        console.log(values.json
          ? JSON.stringify({
              status: 'pending',
              code,
              url: manual ? url : undefined,
            })
          : `请在浏览器核对本次登录码 ${code}${manual
            ? `\n${url}`
            : ''}`)
        if (!manual)
          openBrowser(url, () => controller.abort(new Error('无法打开浏览器，请在可信终端用 --no-open 重新发起登录')))
      }, controller.signal)
      console.log(values.json
        ? JSON.stringify(result)
        : `已登录 @${result.handle} · ${result.origin} · ${result.connection}`)
      return
    }
    if (command === 'logout') {
      const result = await logout()
      console.log(values.json
        ? JSON.stringify(result)
        : '已退出当前工作台登录')
      return
    }
    const { whoami } = await import('./registry')
    const result = await whoami()
    console.log(values.json
      ? JSON.stringify(result)
      : `@${result.handle} · ${result.role} · ${result.origin}`)
    return
  }
  if (command === 'pack') {
    // Hosts may append --project globally. Only the positional source supplies package files.
    const allowed = values.check
      ? ['check']
      : ['output', 'allow']
    if (positionals.length > 2 || Object.keys(values).some(k => !['json', 'project', ...allowed].includes(k)))
      throw new Error('用法 runwove pack [目录] --check 或 --output <文件> [--allow <摘要>]')
  }
  if (command === 'setup') {
    if (positionals.length !== 1 || values.source === '' || Object.keys(values).some(k => !['source', 'json', 'upgrade'].includes(k)))
      throw new Error('用法 runwove setup [--upgrade] [--source 技能目录] [--json]')
    const { setupSkill } = await import('./setup')
    const result = await setupSkill(fileURLToPath(new URL('../', import.meta.url)), values.source, values.upgrade)
    if (!values.json && result.status === 'upgraded') {
      console.log(`Runwove Skill 已更新 · ${result.directory}\n原技能备份 · ${result.backup}\n请在工作台中新开会话。`)
      return
    }
    console.log(values.json
      ? JSON.stringify(result)
      : `Runwove Skill ${result.status === 'installed'
        ? '已安装'
        : '已就绪'} · ${result.directory}\n在工作台中启用 runwove，可试试「用内置视频示例写一段咖啡短片文稿，关闭配音」。`)
    return
  }
  if (command === 'provider' && (source === 'bind' || source === 'sample' || source === 'reconcile')) {
    const allowed = [
      'project',
      'revision',
      'request',
      'json',
    ]
    if (source === 'sample')
      allowed.push('from', 'line', 'start', 'length')
    const [, , alias = '', target = ''] = positionals
    const revision = Number(values.revision)
    const validArgs = source === 'reconcile'
      ? positionals.length === 2
      : positionals.length === 4 && alias && target
    if (!validArgs || !values.project || !values.request || !Number.isSafeInteger(revision)
      || revision < 1 || Object.keys(values).some(k => !allowed.includes(k))) {
      throw new Error('请核对操作参数以及 --project、--revision 和 --request。仅支持用户在本机页面确认')
    }
    const cursor = { requestId: values.request, revision }
    const { startInteraction } = await import('./web')
    const root = new URL('../web/', import.meta.url)
    if (source === 'reconcile' || source === 'bind') {
      return startInteraction(root, {
        type: 'approval',
        project: values.project,
        request: source === 'reconcile'
          ? { ...cursor, kind: 'reconcile' }
          : {
              ...cursor,
              kind: 'bind',
              alias,
              connection: target,
            },
      }, !!values.json, true)
    }
    const from = values.from?.[0]
    if (!from || values.from?.length !== 1 || !values.line)
      throw new Error('试音需要一个 --from 文稿ID 和 --line 行号')
    return startInteraction(root, {
      type: 'approval',
      project: values.project,
      request: {
        ...cursor,
        kind: 'sample',
        alias,
        id: target,
        from,
        line: Number(values.line),
        start: values.start === undefined
          ? undefined
          : Number(values.start),
        length: values.length === undefined
          ? undefined
          : Number(values.length),
      },
    }, !!values.json, true)
  }
  if (values.line !== undefined || values.start !== undefined || values.length !== undefined)
    throw new Error('--line、--start 和 --length 仅用于 provider sample')
  if (command === 'provider' && source === 'add') {
    if (positionals.length !== 3 || positionals[2] !== 'minimax' || Object.keys(values).some(key => !['json', 'no-open'].includes(key)))
      throw new Error('用法 runwove provider add minimax [--json] [--no-open]，请勿在命令行提供密钥')
    const { startInteraction } = await import('./web')
    return startInteraction(new URL('../web/', import.meta.url), { type: 'connection' }, !!values.json, !values['no-open'])
  }
  if (command === 'view') {
    if (positionals.length !== 2 || Object.keys(values).some(key => !['project', 'json', 'no-open'].includes(key)))
      throw new Error('用法 runwove view <ID> --project <目录> [--json] [--no-open]')
    const { startInteraction } = await import('./web')
    return startInteraction(new URL('../web/', import.meta.url), { type: 'view', project: values.project ?? '.', id: source }, !!values.json, !values['no-open'])
  }
  if (values['no-open'])
    throw new Error('--no-open 仅用于 view 或 provider add')
  if (command === 'import') {
    const allowed = ['json', 'output', 'name', 'allow']
    if (positionals.length > 2 || values.output === '' || values.allow === '' || Object.keys(values).some(key => !allowed.includes(key)))
      throw new Error('用法 runwove import [工程目录] [--output 新目录] [--name 名称] [--allow 计划ID] [--json]')
    const { importWorkflow } = await import('@runwove/runtime-local')
    const result = await importWorkflow(source, { name: values.name, output: values.output, allow: values.allow })
    if (values.json) {
      console.log(JSON.stringify(result))
      return
    }
    if (result.saved) {
      console.log(`已生成工作流草稿 · ${result.destination}\n请编辑阶段、技能和配置，再用 runwove dev 调试。`)
      return
    }
    const { documents, packageScripts, scripts, warnings } = result.found
    console.log(`工程 · ${result.source}\n草稿 · ${result.destination}\n只预览，不执行脚本、不复制原文和素材。`)
    const detected = [
      ...documents,
      ...scripts,
      ...packageScripts.map(key => `package.json#${key}`),
    ]
    console.log(`发现 · ${detected.join('、') || '技能目录'}`)
    for (const warning of warnings)
      console.log(`提示 · ${warning}`)
    for (const [file, text] of Object.entries(result.files))
      console.log(`\n--- ${file} ---\n${text}`)
    console.log(`确认以上草稿后，在原命令后附加 --allow ${result.planId}`)
    return
  }
  if (command === 'init') {
    if (positionals.length > 2 || Object.keys(values).some(key => !['name', 'author', 'license', 'json'].includes(key)))
      throw new Error('用法 runwove init [目录] [--name 名称] [--author 账号名] [--license 许可] [--json]')
    const { initWorkflow } = await import('@runwove/runtime-local')
    const created = await initWorkflow(source, values.name, {
      author: values.author?.[0],
      license: values.license?.[0],
    })
    console.log(values.json
      ? JSON.stringify(created)
      : `✓ ${created.name} · ${created.root}\n${created.files.join('\n')}\n进入源目录后运行 runwove dev 开始调试。`)
    return
  }
  if (!command || command === 'dev') {
    const allowed = command
      ? [
          'port',
          'json',
          'once',
          'stage',
          'input',
          'config',
        ]
      : ['port', 'json']
    if (positionals.length > 2 || Object.keys(values).some(key => !allowed.includes(key)) || (values.once && values.port !== undefined))
      throw new Error('命令参数无效，使用 runwove --help 查看用法')
    const port = Number(values.port ?? 0)
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new Error('端口必须为 0 至 65535 的整数')
    let development
    if (command) {
      const { developmentWorkspace, inspectDraft } = await import('@runwove/runtime-local')
      const workspace = await developmentWorkspace(source)
      const options = {
        stage: values.stage,
        inputs: fields(values.input),
        config: fields(values.config),
      }
      process.env.RUNWOVE_HOME = workspace.home
      development = { ...workspace, options }
      if (values.once) {
        const draft = await inspectDraft(workspace.root, options)
        const { plan, stages, diagnostics } = draft
        if (!diagnostics.ready)
          process.exitCode = 2
        if (values.json) {
          console.log(JSON.stringify(draft))
          return
        }
        console.log(`${plan.workflow.name} · ${plan.files.length} 个文件 · ${plan.workflow.digest}\n${stages.map(s => s.id).join(' → ')}`)
        console.log(`${diagnostics.stage} · ${diagnostics.ready ? '当前阶段已就绪' : '需要补充'}`)
        for (const item of diagnostics.findings)
          console.log(`[${item.severity}] ${item.field} · ${item.message}`)
        return
      }
    }
    const { startWeb } = await import('./web')
    const url = await startWeb(new URL('../web/', import.meta.url), port, development)
    const label = development
      ? `调试工作台\nRUNWOVE_HOME=${development.home}`
      : '本机设置'
    console.log(values.json
      ? JSON.stringify({ url, home: development?.home })
      : `Runwove · ${label}\n请在本机浏览器打开 ${url}\n链接仅供自己使用。按 Ctrl+C 停止服务。`)
    return
  }
  if (values.name !== undefined || values.once)
    throw new Error('--name 仅用于 init 或 import，--once 仅用于 dev')
  if (command === 'mcp') {
    if (positionals.length !== 1 || Object.keys(values).some(key => !['project', 'source'].includes(key)) || values.project === '' || values.source === '')
      throw new Error('用法 runwove mcp [--project 项目目录] [--source 目录或 ZIP]')
    const { serveLocal } = await import('@runwove/mcp')
    await serveLocal({ project: values.project, source: values.source })
    return
  }
  if (values.source !== undefined || values.port !== undefined)
    throw new Error('--source 仅用于 setup 或 mcp，--port 仅用于 Web')
  const local = await import('@runwove/runtime-local')
  const print = (result: unknown) => console.log(JSON.stringify(result, null, values.json ? 0 : 2))
  if (values.check) {
    const report = command === 'publish'
      ? await (await import('./registry')).checkPublication(source)
      : await local.checkPackage(source)
    if (!report.ready)
      process.exitCode = 2
    if (values.json)
      return print(report)
    const blocked = command === 'publish'
      ? '无法发布'
      : '无法打包'
    console.log(`${report.ready ? '检查通过' : blocked} · ${report.files.length} 个文件 · ${report.bytes} 字节 · ${report.digest}`)
    if ('zipBytes' in report && report.zipBytes !== null)
      console.log(`上传 ZIP · ${report.zipBytes} 字节`)
    console.log(report.files.join('\n'))
    for (const item of report.findings) {
      console.log(`[${item.code}] ${item.path}${item.line
        ? `:${item.line}`
        : ''} · ${item.message}`)
    }
    return
  }
  if (command === 'catalog' || command === 'subscriptions' || command === 'updates' || command === 'compare' || command === 'submissions' || command === 'submission') {
    const invalid = command === 'compare'
      ? positionals.length !== 3
      : positionals.length > 2
    if (invalid || (command === 'submission' && positionals.length !== 2) || Object.keys(values).some(key => !['json', 'match', 'revoked', 'author'].includes(key)))
      throw new Error('注册中心只读命令参数无效，请使用 runwove --help 查看用法')
    const registry = await import('./registry')
    if (command === 'catalog')
      return print(await registry.catalog(positionals[1], values.match?.[0], values.author?.[0]))
    if (command === 'subscriptions')
      return print(await registry.subscriptions(positionals[1], values.match?.[0], values.revoked))
    if (command === 'submission')
      return print(await registry.submission(source))
    if (command === 'compare')
      return print(await registry.compare(source, positionals[2]!))
    return print(await registry[command](positionals[1]))
  }
  const registryInstall = command === 'install' && /^(?:cloud:|https?:\/\/)/.test(source)
  if (command === 'publish' || command === 'subscribe' || command === 'unsubscribe' || registryInstall) {
    if (positionals.length !== 2 || Object.keys(values).some(key => key !== 'json' && key !== 'allow' && key !== 'revoked' && key !== 'compare'))
      throw new Error('注册中心命令参数无效，请使用 runwove --help 查看用法')
    const registry = await import('./registry')
    if (values.revoked)
      return print(await registry.removeRevoked(source, values.allow))
    if (command === 'publish')
      return print(await registry.publish(source, values.allow, values.compare))
    return print(await registry.accessRelease(command, source, values.allow))
  }
  const project = values.project ?? '.'
  const options = {
    inputs: fields(values.input),
    config: fields(values.config),
  }
  if (command === 'provider' && source === 'list' && positionals.length === 2)
    return print(await local.listProviders())
  if (command === 'artifact') {
    const id = positionals[2]
    if (source === 'repair') {
      if (!id || positionals.length !== 3 || !values.at || !/^[1-9]\d*$/.test(values.at) || values.allow === ''
        || Object.keys(values).some(key => ![
          'project',
          'at',
          'run',
          'allow',
          'json',
        ].includes(key))) {
        throw new Error('用法 runwove artifact repair <ID> --at N [--run 当前运行ID] [--allow 计划ID]')
      }
      return print(await local.repairArtifact(project, id, Number(values.at), { runId: values.run, allow: values.allow }))
    }
    if (source === 'list' && positionals.length === 2)
      return print(await local.listArtifacts(project, values.run))
    if (source === 'impact' && id && positionals.length === 3 && values.run === undefined)
      return print(await local.artifactImpact(project, id))
    if (source === 'show' && id && positionals.length === 3)
      return print(await local.showArtifact(project, id, Number(values.at), { runId: values.run, output: values.output }))
    throw new Error('产物命令或参数无效')
  }
  if (values.run !== undefined || values.at !== undefined)
    throw new Error('仅查阅产物时可用 --run 和 --at')
  if (command === 'history' && positionals.length === 1)
    return print(await local.listRuns(project))
  if (command === 'memory') {
    const scope = local.scopes.find(s => s === (values.scope ?? 'project'))
    if (!scope)
      throw new Error('无效的 --scope')
    const selection = { scope, group: values.group }
    const [, operation, key, value] = positionals
    if (Object.keys(values).some(k => ![
      'json',
      'project',
      'scope',
      'group',
      'if-match',
    ].includes(k))) {
      throw new Error('记忆命令只支持 --project、--scope、--group、--if-match 和 --json')
    }
    if (operation === 'resolve' && positionals.length === 2 && !values.scope)
      return print(await local.resolveMemory(project, values.group))
    if (values.group !== undefined && scope !== 'group')
      throw new Error('操作项目组记忆请同时指定 --scope group 和 --group 名称')
    if (operation === 'get' && key && positionals.length === 3)
      return print(await local.getMemory(project, selection, key))
    if (operation === 'list' && positionals.length === 2)
      return print(await local.listMemory(project, selection))
    if (operation === 'set' && key && value && positionals.length === 4)
      return print(await local.changeMemory(project, selection, key, value, ifMatch?.[0]))
    if (operation === 'remove' && key && positionals.length === 3)
      return print(await local.changeMemory(project, selection, key, null, ifMatch?.[0]))
    throw new Error('记忆命令或参数无效')
  }
  if (command === 'project' && source === 'create' && positionals.length === 3)
    return print(await local.createProject(positionals[2]!))
  if (command === 'project' && source === 'index' && positionals.length === 3)
    return print(await local.indexProject(positionals[2]!))
  if (command === 'project' && source === 'list' && positionals.length <= 3)
    return print(await local.listProjects(positionals[2]))
  if (command === 'prepare' && positionals.length === 2)
    return print(await local.prepareEnvironment(source.replace(/^local:/, ''), values.allow))
  if (command === 'uninstall' && positionals.length === 2)
    return print(await local.uninstallWorkflow(source.replace(/^local:/, ''), values.allow))
  if (command === 'inspect') {
    if (positionals.length !== 2 || !source.startsWith('local:') || Object.keys(values).some(k => !['json', 'project'].includes(k)))
      throw new Error('用法 runwove inspect local:名称@版本 [--json]')
    return print(await local.inspectInstalled(source.slice(6)))
  }
  if (command === 'run' && positionals.length === 2) {
    if (!source.startsWith('local:') && !values.allow)
      throw new Error('请先使用 install 预览安装计划，确认后指定 --allow，或选择已安装的 local:名称@版本')
    const pin = source.startsWith('local:')
      ? await local.findInstalled(source.slice(6), values.digest)
      : await local.installWorkflow(source, values.allow!)
    return print(await local.startRun(project, pin, { ...options, stage: values.stage }))
  }
  if (command === 'status' && positionals.length <= 2)
    return print(await local.status(values.project ?? source, values.verify))
  if (command === 'skill' && positionals.length === 2)
    return print({ name: source, content: await local.readSkill(project, source) })
  if (positionals.length > 2 || ![
    'validate',
    'doctor',
    'list',
    'install',
    'pack',
  ].includes(command)) {
    const bundle = { id: source, from: values.from ?? [] }
    if (command === 'bundle') {
      if (positionals.length !== 2)
        throw new Error('请指定归档产物 ID')
      if (!values.allow)
        return print(await local.previewBundle(project, bundle))
    }
    const action: Action = command === 'bundle'
      ? { type: 'bundle', ...bundle, allow: values.allow! }
      : actionFor(command, positionals.slice(1), options, values.from)
    const revision = Number(values.revision)
    if (!Number.isSafeInteger(revision) || revision < 1 || !values.request)
      throw new Error('先读取 status，再指定 --revision 和 --request')
    return print(await local.updateRun(project, { revision, requestId: values.request, action }))
  }
  if (command === 'list') {
    const items = await local.searchWorkflows(positionals[1])
    console.log(values.json
      ? JSON.stringify(items)
      : items.map((p) => {
        const label = [p.title, p.author].filter(Boolean).map(s => JSON.stringify(s)).join(' · ')
        return [
          `${p.name}@${p.version}`,
          p.registry?.origin,
          p.digest.slice(0, 12),
          p.unreadable ? '清单无法读取' : label,
        ].filter(Boolean).join('  ')
      }).join('\n') || '未找到已安装的工作流')
    return
  }
  if (command === 'install') {
    if (!positionals[1])
      throw new Error('请提供目录、ZIP、内置示例或已订阅的固定版本链接')
    const path = source === 'builtin:video-production'
      ? fileURLToPath(new URL('../web/example.zip', import.meta.url))
      : source
    if (!values.allow)
      return print(await local.prepareWorkflow(path))
    const result = await local.installWorkflow(path, values.allow)
    console.log(values.json
      ? JSON.stringify(result)
      : `${result.reused ? '复用' : '已安装'} ${result.name}@${result.version} · ${result.files.length} 个文件`)
    return
  }
  if (command === 'pack') {
    if (!values.output)
      throw new Error('请用 --output 指定 ZIP 文件，或用 --check 预览')
    const result = await local.packWorkflow(source, values.output, values.allow)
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
    ...options,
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
