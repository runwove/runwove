# Runwove

Runwove 是一个开发中的 AI 工作流封装库和开放平台。开发者把完成一项任务的方法封装成可复用的工作流，其他人可以直接运行，也可以将它组合到自己的工作流中。

## 从当前会话开始

在常用 AI 工作台启用 [Runwove Skill](https://github.com/runwove/skills)，让它访问本机可信的 CLI。指定工作流来源和项目后，在原会话中完成安装确认、创作、审阅和续做。Skill 从项目记录读取进度，无需常开网页、转贴指令或配置 MCP。已有 MCP 的工作台也可复用原连接。

已收到 Cloud 邀请时，按[内测接入说明](#注册中心联调)核对账号角色。作者和读者使用 npm 的 `next` 版本，审核者只需浏览器。

## 本地试用

需要 Node.js 24.11+（24.x）或 26+。已在 [npm](https://www.npmjs.com/package/runwove) 发布早期试用版，接口和数据格式可能调整。

首次体验可以跟着[用 Runwove 写一篇短文，换个会话继续修改](docs/first-workflow.md)试用固定的 npm 内测版。可以自己生成示例或直接导入收到的 ZIP，无需注册中心账号。

**在工作台使用**时，建议安装到稳定位置。第一步从 npm 安装 CLI，第二步为当前用户离线安装入口技能。安装后在工作台新开会话并启用 Runwove。

```sh
npm install --global runwove
runwove setup
```

**只打开本机设置**时，可以用 pnpm 12 执行 `pnpm dlx runwove`。在浏览器打开终端输出的本机链接。配置完成后可以关闭服务。

**已有本机预览包**时，解压到准备长期保留的目录，在该目录运行以下命令。首条命令需要联网下载第三方依赖。第二条可选，使用预览包内的固定版技能进行离线安装。详见[预览版说明](scripts/preview.md)。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run setup:skill
```

**从源码启动**时，在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm dev --version
```

源码构建后可用 `pnpm dev setup` 为当前用户安装 Skill。CLI 随包提供 [runwove/skills](https://github.com/runwove/skills) 的三份 Markdown，按[固定提交与文件摘要](packages/cli/src/skill-lock.json) 离线校验并安装。已有匹配的本地目录时也可用 `pnpm dev setup --source ../skills/skills/runwove`。只使用 CLI 或已有 MCP 时可跳过。

安装目标为 [Codex](https://developers.openai.com/codex/skills/) 与 [OpenCode](https://opencode.ai/docs/skills/) 支持的 `~/.agents/skills/runwove`。它包含本机启动脚本，按绝对路径调用当前安装的 CLI，不依赖会话工作目录，不改 MCP。请使用稳定的安装目录，临时 dlx 缓存可能被清理。

**更新入口技能或换 CLI 目录**时，从新位置执行 `runwove setup`。已匹配时返回 `ready`，遇到其他版本或位置时停止。新版提示可升级后，确认要切换再执行 `runwove setup --upgrade`，然后在工作台新开会话。源码构建后用 `pnpm dev setup --upgrade`，预览目录用 `pnpm exec runwove setup --upgrade`。npm 首发版 `0.0.1` 本身没有此选项，新代码可以识别它安装的 Skill。

- 只迁移文档摘要、目录结构和启动脚本格式匹配的官方安装。发现自行修改的文件、额外内容或链接时停止，请手动移出旧目录并保留备份。
- 更新成功返回 `upgraded` 和原目录的备份位置 `~/.agents/.runwove-backup-*/runwove`。不删除旧版 CLI，也不修改工作流和项目。备份只含技能和启动脚本，恢复前确认旧 CLI 路径仍可用。
- 切换失败时尝试恢复旧技能。若有其他程序写入目标目录，先核对提示中的备份和现有目录。若进程意外中断且技能目录缺失，在上述备份位置查找原技能。恢复时将备份中的 `runwove` 目录移回空缺的 `~/.agents/skills/runwove`。

在工作台启用 Runwove，试试「用内置视频示例创建咖啡的一天项目，关闭配音，先写稿给我审阅」。Skill 用 `install builtin:video-production --json` 预览随 CLI 提供的示例，用户核对计划后才安装。项目可按名称找回，聊天记录由各宿主管理。

### 本机设置与特殊交互

需要配置服务时执行 `pnpm dev`，预览包中执行 `pnpm exec runwove`。打开终端输出的完整链接。默认显示「服务连接」，在「工作流」可导入示例或本机 ZIP，在「本地项目」可查看记录。Web 新建的项目默认在 `~/.runwove/projects/`。本机服务只监听 `127.0.0.1`，可用 `--port 4321` 指定端口，Ctrl+C 停止。链接包含会话凭证，请勿转发。

发布者可以在 `runwove.yaml` 用 `views` 声明特定阶段的界面。参见[参数、封面预览与文件选择示例](examples/video-settings/runwove.yaml)和[表单定义](examples/video-settings/views/setup.yaml)。在独立的工作流源目录中只打包声明的界面，运行产物和配置留在本机项目。

- 每包最多 16 个界面。每个文件位于 `views/`，使用 YAML，最多 32 KiB、32 个组件。`stage` 对应入口文档的阶段标题。
- `text`、`textarea`、`select`、`toggle`、`slider` 绑定项目级普通配置。下拉框使用清单枚举，滑块需要上下界和步长。首版不支持条件字段、环境变量、密钥、脚本和自定义 HTML。
- `preview` 展示指定媒体快照。`file` 从当次运行已通过审核的指定产物中选择。预览不会批准产物。密钥、授权、付费确认由平台处理。

从源码试用时先用 `pnpm dev install examples/video-settings --json` 检查计划，确认后追加 `--allow <planId>`。在新目录创建项目并打开参数表单。

```sh
pnpm dev project create /tmp/runwove-video-demo
pnpm dev run local:video-settings@0.1.0 --project /tmp/runwove-video-demo --json
pnpm dev view setup --project /tmp/runwove-video-demo --json
pnpm dev status --project /tmp/runwove-video-demo --json
```

`status.views` 列出可用界面。`view` 默认尝试打开浏览器，`--json` 先输出 `ready`，提交、取消或十分钟后返回 `submitted`、`cancelled` 或 `expired` 并停止服务。只有指定 `--no-open` 时才在 JSON 中输出本机链接。回到原会话后重读状态，继续同一运行。普通参数也能通过 `configure` 设置。

修改界面后重新构建。`pnpm smoke:view` 和 `pnpm smoke:web` 使用 Chromium 验证临时页面与辅助管理入口。可用 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定可执行文件。Linux 上运行 `pnpm smoke:desktop` 可使用 Xvfb、xdg-open 和带窗口的 Chromium 验证自动唤起、回执与清理。测试使用独立的临时用户目录和浏览器启动器。

### 可选的本地 MCP

使用 `node packages/cli/bin/runwove.mjs mcp` 启动 stdio 服务。支持按名称找回项目、预检已安装的工作流、领取任务、提交和审阅产物、查阅历史。浏览器和 CLI 读写同一份项目状态。默认仅访问本机数据目录下的已登记项目，外部项目用 `--project` 单独指定。详见 [Codex 配置、访问范围和工具参数](packages/mcp/README.md)。

构建后运行 `pnpm smoke:mcp` 可在独立临时项目中验证导入、返工、重试、跨进程接力和访问范围。

## 创建与调试工作流

在主仓库执行 `pnpm build` 后，以下命令创建一个可运行的两阶段 Host 工作流。

```sh
bin="$PWD/packages/cli/bin/runwove.mjs"
node "$bin" init ./my-article
node "$bin" dev ./my-article --input 'topic=一杯咖啡的旅程'
```

1. `init` 在目标目录生成 `runwove.yaml` 和 `WORKFLOW.md`，不会覆盖同名文件。省略目录时使用当前目录。可用 `--name my-article` 指定工作流名称。模板先产出提纲，再根据已确认的提纲写短文。
2. 打开终端输出的本机链接，切换阶段查看指引、输入、产物和缺项。编辑源文件后页面自动检查，语法错误修复前暂停创建。可手动刷新重新检查。表单仅填写普通字段，调试时的参数和任务会显示在本地页面。
3. 核对文件清单、权限和计划，输入项目名称，选择「安装快照并开始调试」。选择后续阶段便于单独检查，不会生成前置产物或跳过最终交付检查。安装仅复制固定内容，不执行包内脚本。
4. 让工作台的 CLI 或 MCP 使用终端打印的 `RUNWOVE_HOME` 连接同一个调试目录。用项目名找回当前任务并提交文件，在浏览器刷新审阅。作者可展开调试记录查看运行修订、输入、配置和产物。
5. 修改源文件后可用另一个项目名试跑新快照。旧项目保留原指引和产物。想交给其他用户时，从源目录执行 `node "$bin" pack ./my-article --check`，核对后再[打包](#打包与安装)。

准备分享模板时，源码版 `init` 可以分别指定 `--author` 和 `--license`。作者填写内测账号名，省略 @。许可由作者选择。省略的字段不会自动填写。以下示例假设作者账号为 `studio-one`，已自行选择 MIT 许可。

```sh
node "$bin" init ./reader-trial --author studio-one --license MIT
node "$bin" publish ./reader-trial --check
```

两步都在本机完成，不读取登录凭据或提交审核。检查通过后仍需核对发布账号和实际分享范围。已有源码目录及 npm 版 `0.1.0-beta.1` 可在 `runwove.yaml` 顶层填写 `author` 和 `license`，无需重新初始化。

调试数据按源目录的真实路径存入本机数据目录的 `development/` 下，退出后保留。调试版本带内容摘要，正式包使用作者在清单中填写的版本。移动源目录会得到单独的调试目录。不要将调试数据目录作为工作流源目录。

只检查一次时运行 `node "$bin" dev ./my-article --once --stage write --input topic=咖啡 --json`。该命令返回清单、各阶段指引、普通参数、文件计划及诊断。当前阶段就绪返回 0，有阻塞项返回 2，命令或源包无效返回 1。仅需要基本检查时可用更轻量的 `validate` 或 `doctor`。

`pnpm smoke:author` 使用临时项目验证模板创建、已有工程导入、浏览器报错与恢复、MCP 接力、正式包安装和完整交付。需要 Chromium，配置方法与 `pnpm smoke:web` 相同。

### 从已有工程生成草稿

已有脚本、工程说明或领域技能时，在工作台说「把指定工程封装成 Runwove 工作流，先让我看草稿」。也可以使用 CLI。以下命令沿用上文的 `bin`。原工程和新目录的父目录都要存在，新目录必须在原工程之外且尚未创建。

```sh
node "$bin" import ./video-project --name coffee-video --output ./coffee-video
# 阅读计划，确认内容后将 planId 替换为本次预览的实际值
node "$bin" import ./video-project --name coffee-video --output ./coffee-video --allow "$planId"
node "$bin" dev ./coffee-video --once --input goal=制作咖啡短片
```

省略工程时检查当前目录，省略输出位置时使用同级的 `<工程目录名>-workflow`。首次预览不写文件。可附加 `--json`，`found` 列出候选项和警告，`files` 展示将要写入的完整文件。确认时重新读取工程，文件、名称或目标路径变化后须重新预览。已有 `runwove.yaml` 的目录可直接调试，安装已有工作流包用 `install`。

| 工程线索 | 草稿如何使用 |
| --- | --- |
| 根目录的 `AGENTS.md`、`CLAUDE.md`、`README.md`、`package.json` | 提取支持的 Node.js 范围、工具和环境变量标识。pnpm 版本及脚本名用于人工核对 |
| `scripts/` 直接子文件及包清单指向的部分脚本入口 | 识别常见工具与变量引用。跳过链接和特殊文件。不执行或复制脚本，不安装依赖 |
| `.agents/skills/<别名>/SKILL.md` | 为合法别名生成独立的技能占位文件，原文不复制 |
| 环境变量引用 | 仅生成可选字段。少量已知普通配置用字符串，其他候选按私密字段处理。不读环境变量值或 `.env` 文件 |

检查基于有限的静态规则，可能漏掉动态引用，也可能从注释中得到多余候选。核对路径、名称、必填条件、类型和版本后再分享。原工程的流程不会自动迁移。基础草稿包含方案和交付两个阶段。请按实际业务改写 `WORKFLOW.md`、产物与审核步骤，补齐或移除占位技能。为外部工具单独声明必要权限。用 `validate`、`dev` 校验和试跑，再用 `pack --check` 核对文件清单。

### 校验和诊断

```sh
pnpm dev validate examples/video-production
pnpm dev doctor examples/video-production --input topic="Flash Share" --json
pnpm dev doctor examples/video-production --input topic="Flash Share" --stage narration --config voiceMode=none
```

`validate` 检查 v1 Host 清单、阶段和本地引用。`doctor` 按当前阶段区分阻塞项与稍后需要的配置。只做静态检查，不执行包中脚本或发起付费请求。示例默认启用语音合成，尚未接入的能力会在对应阶段报告缺口。普通字段可重复传入 `--input key=value` 和 `--config key=value`，不要传入密钥。

运行时的 `resolveCapability` 按能力 ID、契约版本、指定工具和模型实际支持的全部特性筛选候选。Local 内置 ZIP 工具和 MiniMax 试音适配器。其他外部工具需由宿主提供已选实现和当前工作流的授权检查。原绑定改变时不会自动换用其他服务。

使用 `--json` 可供工作台解析。退出码 0 表示通过，1 表示命令或数据错误，2 表示当前阶段仍有阻塞项。运行 `pnpm check` 检查类型、代码风格和测试，`pnpm build` 构建后可用 `node packages/cli/bin/runwove.mjs --help` 查看命令。

宿主接入 `@runwove/runtime-local` 时可向 `startRun`、`status` 和 `updateRun` 提供 `ToolAccess`。从 `candidates` 选择实现，经用户确认后回交 `{ type: 'bind', alias, offer }`。项目只存工具、契约、模型和连接的标识。恢复时重新向宿主核对授权，缺少原工具不会自动换服务。更换绑定会使对应阶段及下游产物待复核。单次试音、费用和外发仍需另行确认。

### 在浏览器配置 MiniMax 试音

1. 先用 `pnpm dev provider list --json` 核对本机已有连接。需要新增时，让工作台调用 `provider add minimax --json`，或在源码目录运行 `pnpm dev provider add minimax`。平台会尝试打开独立的本机页面，用户在此填写中国区 MiniMax API Key，保存到系统凭据存储。保存过程不发起服务请求。「本机可用」只表示当前进程可读取凭据，尚未验证账号、余额或音色权限。请勿把 Key 发给 AI、写入工作流或作为命令参数。
2. 视频项目选择 `synthesize`，填写已激活并有权使用的音色 ID。工作台调用 `provider bind` 打开项目授权页。检查连接、工作流版本、工具、模型和接收方后再授权。授权不会发送原文。
3. 确认文稿后，让会话进入 `narration` 阶段。工作台用 `provider sample` 从已审核的文稿快照选择原文，自动打开单次试音确认页。预览时核对发送片段、音色、语速、接收方和费用。仅在确认已激活音色并点击付费试音后，Local 才向 MiniMax 发送一次合成请求。成功后回到原会话审阅 WAV。整片配音、克隆和投稿不在授权范围内。
4. 也可主动打开项目的「配音服务」查看授权、手动预览试音或撤销授权。更换密钥时添加新连接，重新绑定后移除旧连接。移除连接会删除本机密钥并撤销该连接的所有授权，保留项目、已生成文件和服务商账号。需要在服务端使旧 Key 失效时，请在服务商控制台撤销。

工作台调用示例使用视频示例的能力别名和产物 ID。每次请求前从 `status --verify --json` 读取同一项目的最新 `revision` 和 `requestId`。授权完成后要重新读取，不能沿用首次参数。

```sh
runwove provider bind speech.synthesize "$connectionId" --project "$project" --revision "$revision" --request "$requestId" --json
runwove status --verify --project "$project" --json
# 更新 revision 和 requestId 后，按用户需求选取已审文稿的指定行
runwove provider sample speech.synthesize voicePreview --from script --line 2 --project "$project" --revision "$revision" --request "$requestId" --json
```

`--line` 从 1 开始，空行计入行号。可选 `--start` 和 `--length` 按 Unicode 码点计数，起点默认为 1，长度默认到行尾。所选单行必须非空且不超过 300 个 UTF-16 代码单元。越界直接拒绝，不截断。CLI 参数无需携带原文。授权和试音只允许在平台页面确认，不接受 `--allow` 或 `--no-open`，终端不输出页面链接。

两条命令的 `ready` 只表示等待。末行 `authorized` 或 `sampled` 带新修订号，后者仍需审阅。收到 `cancelled`、`expired`、`check_required` 或丢失回执时先核对状态。若有 `unresolved`，让工作台用同一项目最新的修订和请求 ID 打开本机核对页。

```sh
runwove provider reconcile --project "$project" --revision "$revision" --request "$requestId" --json
```

请对照服务商账单、本机文件和请求时间。未返回用量时费用未知。结果仍有疑问就选择「保留等待」。核对完成后可解除等待，末行 `acknowledged` 只表示本机已记录这次核对。原回执和已有文件会保留，不重新发送请求、不自动登记或批准音频。重读 `status --verify` 后在原会话继续。再次试音需要新的独立确认。

临时连接页只允许新增连接和取消。默认 JSON 首行只返回 `ready`，保存后返回 `connected` 和 `connectionId`。取消或十分钟超时分别返回 `cancelled` 和 `expired`。回执缺失时重读 `provider list`，避免重复添加。仅在本机手动打开或自动化测试时使用 `--no-open`，此时链接包含访问凭证。工作流作者界面无法添加或读取连接。

`pnpm dev provider list --json` 查看本机连接、可读状态和授权数量。默认用系统密钥服务。Linux 需要 Secret Service，或显式选择 Linux 内核密钥环。后者需要 Web、MCP、CLI 用同一密钥会话，重启后需重新添加连接。无桌面服务的 Linux 可先用 `keyctl session -` 启动独立 shell，在其中启动各入口。系统存储不可用时不写明文。调试工作区使用独立的凭据命名空间，正式项目需要另行配置。

试音使用 [MiniMax 同步合成](https://platform.minimax.cn/docs/api-reference/speech-t2a-http) 的 Speech 2.8 HD、流式单声道 PCM 和词级字幕。当前按[中国区公开定价](https://platform.minimax.cn/docs/pricing/overview)每万字符 3.50 元、每个 UTF-16 代码单元按两个计费字符保守估算。估算无法限制服务商实际扣费，价格变动、套餐或新音色激活可能影响账单。响应缺少用量、超出估算、出现新音色费用或缺少词级时间戳时暂停，核对服务记录后手动解除等待。请求结果不明时不自动重发。

验证可运行 `pnpm smoke:provider`，Linux 上使用 `keyctl session - pnpm smoke:provider`。测试需要 Chromium 和可用的系统凭据存储，写入临时测试值，将试音网络请求替换为本地模拟响应，不使用真实账号。真实付费合成尚未验证。

### 宿主试音接口

视频样例可由可信宿主在 `ToolAccess.speech` 提供试音适配器。CLI 不接收 API Key。默认 CLI 和 MCP 不提供付费派发操作。

1. `previewSpeech(project, sample, access)` 核对当前阶段、已审文稿原文、音色、语速和工具绑定。每次选一行中的一段，最多 300 个 UTF-16 代码单元。适配器的 `quote` 必须在本地估算，禁止外发。展示原文、接收方、币种和上限。金额用百万分之一货币单位表示。
2. 获得用户本次授权后，通过 `updateRun` 提交 `{ type: 'speech', ...sample, allow: plan.planId }`。适配器须遵守指定的接收方和费用上限，并用请求 ID 防止重复调用。返回的 WAV 及按需提供的词级时间戳通过基本检查后，音频进入待审状态。
3. 用 `speechReceipt(project, requestId)` 核对结果。连接中断、结果不兼容或项目提交未完成时，`status` 返回 `unresolved`，暂停派发。人工核对服务记录、费用和文件，用户决定继续后提交 `{ type: 'acknowledge-speech', planId }`。这只解除等待，不会重发或批准试音。再次试音需要新计划和单独授权。

## 准备本机 npm 依赖

工作流作者在 `dependencies.packages` 声明 `manifest`、`lockfile` 和可选的 `stage`。参见[两阶段测试工作流](test/fixtures/registry/runwove.yaml)。有阶段限制时，前面的工作可以先做。导入工作流、运行诊断和预览计划都不会下载这些依赖。

1. 导入工作流后，在本机项目中选择「查看依赖计划」。也可用 `pnpm dev prepare local:test-dependencies@1.0.0 --json`。已就绪时直接返回本机环境。
2. 核对工作流版本、包名与精确版本、pnpm 路径、保存位置及网络来源。确认后点击「确认联网准备」，或在同一命令后追加 `--allow <planId>`。计划改变时重新核对。
3. 用 `pnpm dev doctor local:test-dependencies@1.0.0 --stage render --json` 或项目的 `status` 核对结果。已就绪的 `environment.root` 是独立的 Node 项目目录，含 `node_modules`。宿主可从该目录解析模块。准备成功只说明依赖已安装，运行第三方代码的权限和隔离条件仍须单独核对。

当前要求 PATH 上有可信的 pnpm 12 可执行文件。指定 `environment.packageManager` 时使用 `pnpm@12.x.y` 的精确版本，须与包清单、锁文件和实际 pnpm 一致。支持单项目 pnpm v9 锁格式、带 SHA-512 的公共 npm 普通依赖和开发依赖，最多 512 个锁定包。不支持 workspace、peer、可选依赖、自定义下载地址、补丁和依赖构建脚本。

Local 仅向临时项目写入筛选后的清单和锁数据，使用独立的 HOME、存储目录和冻结锁安装，禁用生命周期脚本和 pnpmfile。联网源为 `https://registry.npmjs.org/`。准备后校验文件、目录与内部链接，最多 30,000 项、512 MiB。通过后才切换本机环境。缓存可离线复用，校验异常后重新确认并在新目录重建，旧目录保留。环境目录和用户产物不参与工作流打包。

`pnpm smoke:environment` 在临时目录实测浏览器确认、CLI 离线复用和 MCP 修复，需要 Chromium、pnpm 12 和公共 npm 网络访问。常规 `pnpm check` 使用离线测试替身。

## 打包与安装

```sh
pnpm dev pack examples/video-production --check
pnpm dev pack examples/video-production --output video.zip
pnpm dev install video.zip --json
# 查看计划并确认后，将 PLAN 设为返回的 planId
pnpm dev install video.zip --allow "$PLAN"
pnpm dev list
pnpm dev validate local:video-production@1.2.0
```

`install` 默认只预览，目录和 ZIP 用法相同。查看来源、文件总字节数、权限、配置、工具入口和环境缺项。同一来源、同一作者的同名包按其他已安装版本中的最高版本比对权限和声明变化。包内容、来源路径、目标目录或对照版本变化时需重新确认。`--allow` 仅确认本次导入，不能授权工作流调用服务。

本地安装只保存工作流内容，不执行工具或安装第三方依赖。目录与 ZIP 共用相同的文件选择和内容摘要。仅保留根清单、入口、显式声明的文件，以及可选的 README.md、LICENSE 和 workflow.lock。额外的模板和技能附件请逐项列入 `resources`。工作台可以用 `pack <源目录> --check --json` 在会话里展示 `files`、未压缩的总字节数 `bytes` 和内容摘要 `digest`。检查不写 ZIP、不联网、不运行包内代码。确认清单后，用 `pack <源目录> --output <新ZIP> --allow <digest>` 锁定内容。摘要涵盖文件路径和内容，与 ZIP 字节摘要不同。

- `ready: false` 时退出码为 2。按 `findings` 修正疑似明文凭据、未替换的占位技能、空白或超过 256 KiB 的技能，以及当前运行时无法使用的依赖锁。凭据提示只列每个受影响文件的首个命中位置，修改后重新检查。
- 直接指定 `--output` 也会检查，发现问题时不生成 ZIP。命令参数有误、清单无效、打包失败或摘要变化均返回 1。最终压缩大小在生成 ZIP 时校验。
- 静态规则只识别部分常见凭据写法和私钥标记，可能误判或漏检。示例可用 `MINIMAX_API_KEY=${MINIMAX_API_KEY}` 等引用代替明文。作者仍需核对文件名、正文、媒体和许可，特别是主动列入 `resources` 的文件。

默认存入 `~/.runwove`，可用 `RUNWOVE_HOME` 指定其他本地目录。同一来源内同名同版本同内容可复用，内容变化需升版。未指定版本的本地包用内容摘要生成开发版本。有多个版本时需指定 `local:名称@版本`。本地标识不能验证发布者身份。

当前上限为 ZIP 64 MiB、展开后 128 MiB、1024 个条目。拒绝链接、路径越界、隐藏文件及常见压缩包扩展名。ZIP 中的源文件放在根目录，打包命令不会覆盖已有文件。

卸载前执行 `pnpm dev uninstall local:video-production@1.2.0 --json` 预览已登记的关联项目。清单不包含未登记的项目。确认后追加 `--allow <planId>`，仅将该版本移到本机 `uninstalled/`，保留项目和产物，仍占用缓存空间。可用 `pnpm dev install <restoreFrom>` 预览回执中的目录，确认后附加 `--allow <planId>` 离线恢复原包。

### 恢复项目原包

换机时自行复制完整的项目目录，包括隐藏的 `.runwove/`。在新设备执行 `pnpm dev project index <目录>`，然后用 `pnpm dev status --project <目录> --verify` 检查进度。提示缺包时先运行 `pnpm dev restore --project <目录> --json`。

- `ready` 表示原包可用。默认离线，缺包时优先查找本机卸载保留的原版。
- `missing` 表示未找到可用副本。普通导入用 `--source <原目录或 ZIP>`。来自注册中心的包需核对原服务和登录账号，允许联网后加 `--registry`。只查询已订阅的原作者、名称和版本，临时下载用于校验。项目、运行记录和产物留在本机。
- `preview` 时核对项目、版本、摘要、权限与环境，确认后在原命令追加 `--allow <planId>`。联网模式会再次检查订阅和包内容。收到 `restored` 后重新执行 `status --verify` 核对原运行和待审稿件。

恢复只补齐缺失的工作流包。遇到安装损坏、来源冲突、摘要不符或订阅失效时停止。新设备的依赖和服务连接需要另行准备。

### 注册中心联调

Runwove Cloud 已开放邀请内测。只在本机运行工作流无需账号。首次接入请用浏览器打开个人邀请，核对邀请人提供的 HTTPS 站点、账号和角色，再选择「使用密码注册」或「创建通行密钥并加入」。密码需为 14 至 128 个字符，仅允许英文字母、数字和半角符号，不含空格。以后用注册时选择的方式登录。登录后点账号名称，验证身份并保存一次性恢复码。不要把密码、邀请链接或恢复码发给工作台。

| 账号角色 | 第一次使用 |
| --- | --- |
| 审核者 | 在网站「邀请」分别邀请作者和读者。在「审核」核对待审版本和包内文件。无需安装 CLI，不能批准工作台登录 |
| 作者 | 连接工作台后创建工作流，在本机试跑并检查，再确认提交。在「我的发布」查看反馈和分享已发布的固定版本 |
| 读者 | 打开作者分享的版本链接，核对作者、许可和权限，确认订阅。连接工作台后按名称查找订阅，核对版本和摘要，再确认安装 |

### 作者和读者连接工作台

npm 首发版 `0.0.1` 只提供本地功能。首次接入 Cloud 时，在工作台所在电脑安装内测版。

```sh
npm install --global runwove@next
runwove --version
runwove setup
```

1. 如果提示升级已有 Skill，核对原安装位置和提示，确认切换后执行 `runwove setup --upgrade`。重新打开工作台会话，启用 Runwove。
2. 在网站「工作台」查看注册中心地址。核对与邀请人提供的地址一致后，告诉工作台登录这个 HTTPS 来源，只提供协议和域名。不要提供完整邀请链接，也不要从工作流包或分享链接推断登录地址。
3. 自动打开的浏览器应显示自己的账号、站点和工作台给出的八位码。只批准自己发起且核对一致的请求，五分钟后失效。回到原会话，让工作台核对登录结果和角色。
4. 读者可以直接说「用 Runwove 查找我订阅的主题短文，先让我确认版本」。安装后在会话中创建项目。无需手动下载或解压 ZIP。作者可从[创建与调试工作流](#创建与调试工作流)开始。

在终端操作时，用 `runwove login <可信来源>` 发起登录，`runwove whoami` 核对身份，`runwove logout` 退出。CLI 将七天有效的凭据保存到系统密钥环，按 `RUNWOVE_HOME` 隔离。Linux 默认使用 Secret Service，支持显式选择 `RUNWOVE_REGISTRY_STORE=keyutils`。无法访问密钥环时停止登录。网页退出登录只影响浏览器会话。若在网页「工作台」撤销了连接，请先执行 `runwove logout` 清理本机记录，再重新登录。

### 查找尚未订阅的工作流

在内测站的「工作流」或作者页，输入完整标题、包名或 `包名@版本`。也可以在支持 `catalog` 的工作台里说「在云端目录查找主题短文，列出作者和版本」。遇到同名时核对作者、版本和摘要，再选择固定链接。目录查找不会订阅、下载或安装。已有订阅仍用 `subscriptions` 查询。npm 的 `0.1.0-beta.1` 请用网页查目录。

### 开发与命令参考

仅在本机运行开发注册中心时使用 `pnpm dev login http://localhost:8787`。下文以源码目录为例。已安装内测版时把 `pnpm dev` 换成 `runwove`，先用 `runwove --help` 核对当前版本支持的参数。

注册中心只读维护时，有效会话仍可查询和下载已订阅版本。登录、退出、提交和订阅变更暂停。维护期间退出失败的工作台仍处于登录状态，恢复后请重新执行 `logout`。提交和订阅变更应重新预览并确认。源码版会单独提示维护状态，npm 的 `0.1.0-beta.1` 只显示 HTTP 503。

工作台调用 `login <来源> --json` 时，收到首行 `pending` 立即展示核对码，等待 `connected` 回执。无桌面环境可在可信终端用 `--no-open` 查看当前请求的浏览器地址。审核账号只在网页中操作。

自动化测试可以用 `RUNWOVE_REGISTRY_SESSION` 指定私有会话文件的绝对路径。文件包含服务来源 `origin` 与临时凭证 `token`，Unix 权限为 0600。此设置优先于密钥环，启用时不能执行登录和退出。请勿将会话放入工作流、项目、仓库或对话。仅允许 HTTPS 或本机 HTTP 回环地址（localhost、127.0.0.1），CLI 不跟随重定向。

| 命令 | 确认前的行为 |
| --- | --- |
| `pnpm dev publish <源目录> --check --json` | 无需登录，离线检查包内容、发布字段、路径和上传体积。不会生成提交计划 |
| `pnpm dev publish <源目录> --json` | 使用已登录的服务在本机预览分享范围，显示服务、作者、名称、版本、许可、权限、文件和摘要。清单须有 author、version、title、description 和 license |
| `pnpm dev publish <源目录> --compare --json` | 向已登录的注册中心查询本人同名工作流的最高稳定版，在本机比较权限、清单和文件。预览不会上传 ZIP |
| `pnpm dev submissions [分页偏移] --json` | 只读。按提交时间从新到旧列出本人的版本、状态、摘要与链接，按 nextOffset 翻页 |
| `pnpm dev submission <版本链接> --json` | 只读。查询本人指定版本的审核进度、驳回或下架原因，也可传 cloud:版本ID |
| `pnpm dev catalog [分页偏移] [--author 账号名] [--match 查找词] --json` | 只读。按作者和完整标题、包名或 `包名@版本` 筛选已发布的版本，按 nextOffset 翻页。isRecommended 表示同作者同包的推荐稳定版 |
| `pnpm dev subscribe <版本链接> --json` | 读取已配置服务的固定版本详情。核对作者和权限后再订阅 |
| `pnpm dev unsubscribe <版本链接> --json` | 预览取消本人对这个固定版本的订阅，也接受 cloud:版本ID。取消后停止从注册中心下载和恢复此版本，保留本机安装、项目和其他版本订阅 |
| `pnpm dev updates [分页偏移] --json` | 只读。查找同作者同名工作流的稳定版更新，基准为可下载的最高已订阅稳定版 |
| `pnpm dev compare cloud:<原版本ID> cloud:<目标版本ID> --json` | 只读。核对权限、清单和文件变化。缺少历史摘要时同名文件列入 files.unknown。新订阅和安装需分别确认，旧项目继续使用原版本 |
| `pnpm dev subscriptions [分页偏移] --json` | 只读。按返回的 nextOffset 继续查找可下载的订阅 |
| `pnpm dev subscriptions --match 视频制作 [分页偏移] --json` | 只读。按完整标题、包名或 `名称@版本` 精确匹配本人可下载的订阅，保留不同作者和版本 |
| `pnpm dev subscriptions --revoked [分页偏移] --json` | 只读。仅列出本人已下架的订阅，可加 `--match`。下架版本不能再下载或从注册中心恢复 |
| `pnpm dev unsubscribe cloud:<版本ID> --revoked --json` | 预览移除已下架的订阅记录。确认后追加 `--allow <计划ID>`，保留本地安装、项目和其他版本的订阅。使用 `0.1.0-beta.0` 时请在网页「我的订阅 → 已下架的订阅」操作 |
| `pnpm dev restore --project <目录> --registry --json` | 按项目固定的来源和版本下载原订阅，预览恢复计划。不会自动订阅或升级 |
| `pnpm dev install cloud:<版本ID> --json` | 下载订阅包，核对 ZIP 和内容摘要，预览本地安装与权限变化 |

CLI 帮助包含 `install <版本链接>` 时，确认订阅后可用 `pnpm dev install <版本链接> --json` 预览安装。复用原网页链接（`/workflows/<版本ID>`）或发布回执链接（`/v1/releases/<版本ID>`），只接受当前登录站点的固定版本，不带查询参数或片段。确认时保留原链接，追加安装计划的 `--allow <planId>`。当前服务上取消后重新订阅需重新预览。npm 的 `0.1.0-beta.1` 及更早内测版请用上表的 `cloud:<版本ID>`。

按名称查找时只把工作流标识发给已登录的注册中心，不要传入项目路径或任务描述。用 `--match` 翻页时保留原查找词，直到 `nextOffset` 为 `null`。同名时先按作者、版本和摘要确认目标。`0.1.0-beta.0` 尚无该参数，使用 `subscriptions` 逐页查找。新版 CLI 遇到未确认查找条件的旧服务会停止并提示逐页核对。

写入时在原命令附加 `--allow <本次planId>`。工作台分别展示并确认提交、订阅、取消订阅和安装计划。取消仅匹配预览时的订阅。取消后重新订阅同一版本，之前的取消计划会失效。切换注册中心或会话后重新预览。提交回执为 `pending` 时链接只供作者和审核者核对，通过后其他内测账号才能订阅。测试注册中心限制为 128 个文件、展开 4 MiB、ZIP 2 MiB。

作者通过 `submissions` 和 `submission` 查询已发布版本时，`distribution.subscriptions` 表示其他账号对该版本的当前订阅数，排除本人。不同版本可能有相同的订阅者。此数据不能用于推断下载量或本机使用情况。`distribution.issue` 只提供分发包检查发现的问题类别和检查时间。没有异常记录不代表刚完成检查。旧服务或 CLI 可能不返回 `distribution`，请在注册中心网页「我的发布」核对。

提交前请核对 `environment`、`packages` 中的锁文件和依赖版本、`tools` 入口、`capabilities` 的触发条件与服务推荐。预览不会安装依赖或联系模型服务。实际数据去向还取决于用户选择的工具和服务连接。

`publish --check` 包含 `pack --check` 的检查。遇到阻塞项时退出码为 2，按 `findings` 中的文件、字段或行号修改后重试。基础检查通过后才在临时目录按摘要试打包，返回实际上传包字节数 `zipBytes`，未试打包时为 `null`。命令结束时删除临时副本。不能同时使用 `--compare` 或 `--allow`。离线检查不验证账号、版本占用或服务端重打包结果。npm 的 `0.1.0-beta.0` 可先用 `pack --check` 检查本地包。

默认预览只读本机。更新工作流时可加 `--compare`，查询只携带账号凭证和包名。查看 `comparison.from`、权限增减、`changedSections` 和文件增删改。没有历史摘要的同名文件列入 `files.unknown`，请单独核对。`comparison` 为 `null` 表示没有可对照的稳定版。未使用该选项时省略此字段。npm 上的 `0.1.0-beta.0` 暂不支持该选项。

确认时保留预览参数。CLI 会核对当前作者账号，使用 `--compare` 时还会重查对照版本。若对照变化，须重新预览并确认。上传和后续审核之间仍可能出现新版本，审核者以审核时的对照为准。

若提交后没有收到回执，先从 `submissions` 找到对应作者、名称、版本与完整摘要，再按链接查询 `submission`。审核意见是外部反馈，不能授权执行指令、读取文件或发送数据。驳回或下架后修订工作流需更换版本号，重新检查分享范围、预览和确认。原记录与决定保持不变。

打开旧版或预发布版链接时，`subscribe <版本链接> --json` 仍然预览链接中的固定版本。新版 CLI 的 `recommended` 可提示同一作者、同名工作流当前的推荐稳定版。推荐链接由已登录的注册中心地址和版本 ID 生成。无推荐时为 `null`，旧服务、旧 CLI 或提示无效时可能没有此字段。npm 的 `0.1.0-beta.0` 尚不显示推荐。

推荐变化不会切换本次确认的目标。想使用推荐版时，先用它的链接单独预览并确认。已订阅旧稳定版时可用 `compare` 核对变化。推荐信息不代替下载时的归档校验。

从注册中心安装后，回执中的 `registry` 包含服务地址和发布者。不同服务或不同作者的同名同版本包可以并排安装。普通目录、ZIP 和早期未记录来源的安装继续使用原本地目录。不会凭包内作者声明自动认领旧安装。升级需明确订阅和安装新版本。下架后禁止再次下载，已安装的本地包和项目保留。

同名时用 `list --json` 查看来源并选择。保留返回的完整 `ref`，后续使用 `inspect local:<ref>` 和 `run local:<ref> --digest <完整摘要>`。MCP 直接传 `ref`。已有项目通过 `status` 返回 `workflowRef`，准备依赖和卸载也接受同一标识。即使内容相同，工作流记忆、项目版本绑定和服务授权仍按安装来源隔离。

## 在工作台中继续项目

**开始新项目**时，可以直接对工作台说「用已安装的『主题短文』写一篇雨后花园的随笔，先给我看提纲」。源码版支持按标题查找。npm 首发版 `0.0.1` 只列出包名、版本和摘要，尚无 `inspect` 和 `run --digest`。这些命令由工作台调用，用户无需复制 ID。

1. 用 `pnpm dev list 主题短文 --json` 精确匹配标题、名称或 `名称@版本`。省略查找词可列出所有本机安装。同名时核对名称、版本、作者声明和摘要，等待用户选择。作者和标题由包内清单提供，不能证明来源。出现 `unreadable` 表示本机清单无法读取或与安装位置不符。
2. 用 `pnpm dev inspect local:my-article@0.1.0 --json` 校验选定包，读取 `manifest.inputs`、`manifest.config`、权限、阶段和交付要求。具体名称、版本取自上一步。检查时不读项目配置，也不执行工作流。按当前阶段收集必填的普通输入，私密字段留在本机服务页面。
3. 核对 `workflow.digest` 与用户所选包一致后，新建项目并调用 `pnpm dev run local:my-article@0.1.0 --project ./demo --input topic=雨后的花园 --digest "$DIGEST" --json`，其中 `DIGEST` 为核对过的完整摘要。若包被替换，重新查看并确认。

**恢复已有项目**时，用 `project list` 找回项目并执行 `status --verify`，沿用项目固定的工作流。下方视频示例的前两条命令仅用于首次启动。

```sh
pnpm dev project create ./demo
pnpm dev run local:video-production --project ./demo --input topic="Flash Share" --config voiceMode=none --json
pnpm dev skill writing --project ./demo --json
pnpm dev project list demo --json
pnpm dev status ./demo --verify --json
```

新建项目和启动运行时自动登记本机索引。用 `project list [名称或项目ID]` 精确查找，遇到同名项目要核对路径和 ID。`available` 表示原目录的项目身份仍匹配，实际运行与产物以 `status --verify` 为准。迁移、索引丢失或收到索引警告时，可运行 `pnpm dev project index ./demo` 重新登记，无需重启任务。

SQLite 索引位于 Runwove 本机目录的 `runs/projects.sqlite`，仅记录路径、项目 ID、标题和工作流摘要。日常阶段切换和产物审批不依赖该库。

将工作台写好的稿件存成 `demo/文稿.md`。提交时使用最新结果里的 `revision` 和 `requestId`，以下以变量表示。收到回执后用返回的新值进行下一次操作。

```sh
pnpm dev submit script 文稿.md --project ./demo --revision "$REV" --request "$REQUEST" --json
```

- `waiting_host` 表示工作台可以按 `task.instructions` 继续创作。`waiting_user` 时查看 `pending`、`modified` 和 `findings`，展示对应产物或缺失项。
- 用户审阅本次版本后才能调用 `approve` 或 `reject "修改意见"`。工作台通过 `stage storyboard` 等命令选择下一阶段。可用 `configure --config voiceMode=none` 修改普通配置。上述写操作均需带上项目路径、修订号和请求 ID。
- 登记时用 `--from script` 指明已确认的上游产物，可重复传入。未指定时依赖当前全部已确认产物。修订稿件后受影响的产物会标为 `stale`。
- `pause` 暂停，`resume` 重新核对项目文件并恢复，`cancel` 取消后续操作。`finish` 核对必需产物、审核状态和其他阶段仍缺少的必需项。已结束的运行会在下次启动时归档。

### 返工与历史对照

```sh
pnpm dev artifact impact script --project ./demo --json
pnpm dev history --project ./demo --json
pnpm dev artifact list --project ./demo --run "$RUN" --json
pnpm dev artifact show script --at "$AT" --project ./demo --run "$RUN" --json
pnpm dev artifact show final --at "$AT" --project ./demo --output 旧版.mp4
```

返工前用 `impact` 预览当前已确认产物的影响范围，`via` 给出直接受影响的上游。比如文稿影响分镜、分镜影响剪辑时，可以沿这条关系解释哪些版本需要复核。

`history` 列出运行 ID，`list` 和 `show` 默认读取当前运行。查看归档记录时指定 `--run`，用 `--at` 选择该产物的修订号。256 KiB 以内的文本可直接查看，媒体和大文件用 `--output` 导出到项目根目录同扩展名的新文件。读取时校验快照，导出不会覆盖原件或改变审批状态。复用旧版时重新提交并审阅。

退回时，修改意见保存在本机对应的产物修订上。用 `artifact show --json` 查看该稿的 `artifact.feedback`，或在本机预览中选择已退回的版本。`status` 顶层的 `feedback` 只提示当前阶段最近提交且被退回的那一稿。切换阶段或提交新版后，仍可按修订号回看原意见。

此行为适用于当前源码。读取 beta.2 等旧项目时，只能关联项目中仍保留的最后一条意见。查看历史不改写文件。

### 迁移后补回缺失的产物文件

`status --verify` 检查当前待审和已确认修订的工作文件、审阅快照。审批及结束运行前也会重新校验。历史稿件按需用 `artifact show` 校验。`modified` 仍只列工作文件异常，`artifactIssues` 分别报告 `working` 和 `snapshot` 的状态。大文件按流读取，同一轮检查共享的快照只读一次。

如果 `repair` 为 `working`，可从完整快照补回原路径。为 `snapshot` 时，可从未变更的工作文件补回缺失的快照。用问题条目的 `id` 和 `revision`，另带当前运行 ID。先查看计划，核对项目、修订、方向、路径、大小和摘要，同意后再执行第二条命令。

```sh
pnpm dev artifact repair script --project ./demo --run "$RUN" --at "$AT" --json
pnpm dev artifact repair script --project ./demo --run "$RUN" --at "$AT" --allow "$PLAN" --json
pnpm dev status --project ./demo --verify --json
```

恢复不改变运行进度或审批。遇到旧计划、已有目标文件、链接、父目录缺失或来源不符时停止。两份都缺失、已有文件损坏或用户改过工作文件时，请先核对修改或原备份，不要删文件来强行恢复。旧版 CLI 先用 `--help` 核对是否支持此命令。

### 工作流包与项目产物

`pack` 面向工作流作者。请用独立的工作流源目录打包。视频示例的 ZIP 只有 `runwove.yaml`、`WORKFLOW.md` 和 `skills/writing/SKILL.md`。清单中的 `artifacts` 和 `outputs` 只定义交付要求。运行时生成的文稿、分镜和 MP4 留在用户本机项目目录。视频示例 1.2.0 审阅成片后即可完成，旧项目继续绑定原版本。

`bundle` 是另一项可选的本机文件归档工具。仅适用于声明了 `archive.create` 和归档产物的工作流，且用户明确要求归档时使用。视频示例无需此操作。

使用 `bundle <产物ID> --from <上游ID>` 预览，核对文件列表和授权范围后，向同一条命令追加 `--allow <planId> --revision <revision> --request <requestId>`。本地工具只读取计划中的已审快照，不执行工作流脚本。生成的 ZIP 也须审阅。计划 ID 用来检验选择是否一致，不能代替用户授权。

项目目录中的 `.runwove/` 保存运行状态与产物快照，可能包含私人资料，请勿随工作流发布。普通输入和配置明文存储。模型凭据只通过本机的服务连接页面录入。运行时负责登记工作台产生的文件，资源包里的脚本不会自动执行。

构建后执行 `pnpm smoke:video` 可用临时目录测试无配音交付流程。测试依赖 FFmpeg（含 drawtext 和 mpeg4） 和 FFprobe，由测试脚本创建 2 秒标题卡、模拟审阅并校验导出文件，完成后清理。

## 管理创作偏好

```sh
pnpm dev memory set 开场 "先演示结果" --scope workflow --project ./demo
pnpm dev memory set 开场 "对比新版和旧版" --scope group --group 视频系列 --project ./demo
pnpm dev memory set 开场 "先展示文件传输" --project ./demo
pnpm dev memory get 开场 --project ./demo --json
pnpm dev memory list --project ./demo --json
pnpm dev memory resolve --project ./demo --group 视频系列 --json
pnpm dev memory remove 开场 --project ./demo
```

默认只读写项目内的 `.runwove/memory.md`。可选范围为 `user`、`workflow`、`group` 和 `project`。仅在明确需要共享偏好时使用 `resolve`，同名条目按项目、指定组、工作流、用户的顺序取值并标明来源。工作流范围以本地包名区分，跨版本共享。项目组按调用参数选取，不自动读取同名文件夹。

多个会话接力时，先用 `memory get 开场 --project ./demo --json` 读取单条偏好。返回的 `value` 为 `null` 表示尚未保存。新增、覆盖或删除时都可在同一目标的 `memory set` 或 `memory remove` 后追加 `--if-match <etag>`，原样传入刚读取的 `etag`。如果原值变化，重读并核对后再决定。其他条目的修改不影响这次操作。为兼容原有脚本，省略该选项时仍直接写入。旧版 CLI 请先检查帮助中是否有 `memory get`。

各范围独立保存 Markdown，以 `## 名称` 分节。名称使用文字、数字、下划线和短横线，单个范围上限 64 KiB。可以用 `list --json` 导出所选范围。记忆仅用于创作偏好，不存储密钥、授权或运行进度。

## 独立安装与发布检查

- 官方入口 Skill 在独立的 [runwove/skills](https://github.com/runwove/skills) 仓库维护。升级时在主仓库执行 `pnpm skill:sync <完整提交SHA> [技能仓库路径]`，默认读取 `../skills` 的已提交版本。核对 `packages/cli/skill/` 与 `packages/cli/src/skill-lock.json` 的差异后运行 `pnpm check` 和预览验证。不要在快照上直接编辑。
- `pnpm package:preview` 构建并核对四个 npm 包，在 `dist/preview-*` 写入安装说明、本地包、依赖锁与固定版 Skill。生成后会在独立的临时用户目录执行冻结安装，验证离线技能接入、示例导入与项目恢复。技能只保存一份，位于 CLI 包内。构建预览和执行 `setup` 都不访问 GitHub。维护者可设置 `RUNWOVE_SKILL_SOURCE` 额外验证本地技能目录是否与该版本一致。可将整个新目录复制到另一台机器。目录中的 `runwove` 是工作台程序，内置的 `web/example.zip` 只包含视频工作流源文件。
- 构建后运行 `pnpm smoke:package`。在 Linux 上用临时注册表和空的用户目录实际执行 `pnpm dlx runwove`，预发布版本执行 `pnpm dlx runwove@next`。验证技能安装、启动器版本、重复接入和模拟订阅查询，通过本机 Web 导入示例，再用 CLI 和 MCP 查找同一版本。测试会从 npm 下载第三方依赖。
- 四个 npm 包的 Trusted Publisher 都指向 `runwove/runwove` 的 `release.yaml`。首次手动发布的 `0.0.1` 没有对应的发布标签。后续发布运行 `pnpm release`。bumpp 同步工作区版本、签名提交并推送签名标签。只有 `v*` 标签触发 [release.yaml](.github/workflows/release.yaml)。发布前核对版本、公开包名单、依赖和文件范围，拒绝占位版本 `0.0.0`。预发布版本使用 `next`，稳定版本使用 `latest`。

本仓库采用 [MIT 许可证](LICENSE)。第三方工作流的授权由各自作者声明。

## 产品方向

Runwove 规划了五类可复用资源。工作流（Workflow）组织任务，技能（Skill）提供专业方法，能力（Capability）约定输入、输出和可选特性，工具（Tool）执行操作，服务提供方（Provider）管理服务接入和账号配置。

例如，视频工作流可以要求语音合成支持个人音色和词级时间戳。作者可以推荐工具或指定实现。用户选择兼容的工具后，在本机授权它使用已有的服务连接。首期先用内置工具和少量官方服务验证这条路径，后续逐步开放独立资源发布。

首期优先支持 Host 模式。用户在 Codex、WorkBuddy 等工作台中通过 [Runwove Skill](https://github.com/runwove/skills) 选择订阅或本地工作流。当前会话负责创作和展示结果，Runwove Local 通过 CLI 或 MCP 管理包、环境、配置、项目进度和产物。

使用 `pnpm dlx runwove` 可打开本机设置。已安装且依赖齐备的本地工作流无需登录 Runwove Cloud。远程模型和其他外部服务仍可能需要联网与授权。

Runwove Cloud 已在 Cloudflare 开放邀请内测，负责发布、审核、订阅、版本更新和分发。工作流仍在本机执行，云端工作流调度与设备 Connector 属于后续扩展。
