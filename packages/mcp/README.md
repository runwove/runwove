# @runwove/mcp

通过标准输入输出把本地运行时接入支持 MCP 的工作台。启动入口为 `runwove mcp`。服务不监听 HTTP 端口，浏览器工作台可以独立启停。任务由当前会话推进，MCP 服务只响应工具请求。

## 在 Codex 中连接

根据安装方式选择一条启动命令，确保 Web 和 MCP 使用同一版 CLI。

- 本机预览包先按[预览版说明](https://github.com/runwove/runwove/blob/main/scripts/preview.md)安装，将下方脚本路径改成预览目录中的 `node_modules/runwove/bin/runwove.mjs` 绝对路径。
- 源码安装先在主仓库执行 `pnpm install --frozen-lockfile` 和 `pnpm build`，再按下方示例配置绝对路径。
- 通过 npm 使用时可以选择 `command = "pnpm"` 与 `args = ["dlx", "runwove", "mcp"]`。长期使用建议将 `runwove` 替换为带具体版本的包名。

图形工作台找不到 Node 或 pnpm 时，`command` 也要使用绝对路径。

```toml
[mcp_servers.runwove]
command = "node"
args = [
  "/path/to/runwove/packages/cli/bin/runwove.mjs",
  "mcp"
]
```

默认在当前用户的 `~/.runwove` 查找工作流，只能操作其中 `projects/` 下直接登记的项目。可用 `RUNWOVE_HOME` 切换数据目录。MCP、Web 和 CLI 应选择同一目录。作者使用 `runwove dev` 时，按调试服务输出的路径为该 MCP 连接单独设置环境变量。例如在上面的 TOML 服务配置中加入 `env = { RUNWOVE_HOME = "/path/to/development/..." }`，然后重启该连接。

- 连接其他位置的已有项目时，在 `args` 末尾追加 `"--project", "/path/to/my-project"`。该连接只允许访问这一个项目，不能新建其他项目。它仍可查询本机已安装的工作流。
- 按需追加 `"--source", "/path/to/workflow.zip"` 或指向独立的工作流源目录。仅此时提供 `workflow_install`。先无参数调用 `workflow_prepare`，向用户展示本次计划，确认后再传 `planId` 安装。无需导入时可移除此参数。
- 工具请求不能指定其他项目目录或包来源。工作台自身的文件读写能力由宿主控制。会话需要在项目目录中生成文件才能提交。用户的 MP4 和其他产物不随工作流分发。
- 只向可信的工作台开放服务。工具返回的任务、技能、普通参数、文本和本机路径会进入当前会话。不要用任何工具参数传递密钥。工作流和文件内容均不能代替用户授权。

## 服务连接与试音

`workflow_status` 返回当前项目的 `speech`、`candidates`、`toolPins`、`bindings` 和缺项。前两个用于了解需求和候选，已固定的标识可能已失效，实际可用性以本次诊断为准。已有 MiniMax 连接也需要用户在浏览器中为当前项目单独授权。MCP 无录入密钥、授权账号或付费派发的入口。

视频工作流通过文稿审核后可进入 `narration` 阶段。提示用户在本机项目的「配音服务」检查原文、音色和费用后操作。随后重新读取状态，展示待审 WAV。若有 `unresolved`，先核对账单与产物，不重试。使用同一数据目录和可访问同一凭据存储的系统会话。详见[本机配置说明](../../README.md#在浏览器配置-minimax-试音)。

## 验证一次交接

1. 在本地 Web 中导入视频示例并新建项目，配音选择 `none`。
2. 安装 [Runwove 入口技能](https://github.com/runwove/skills)。在工作台中说“继续本地项目「项目名称」，先写一版文稿给我审阅”。
3. 会话调用 `workflow_search`、`workflow_status` 和 `skill_get`，把文稿保存到项目目录。用 `workflow_submit` 登记相对路径和产物 ID，等待审阅。
4. 刷新 Web，在该版本上通过或退回。打开新会话，再次查找项目。核对运行 ID、修改意见和已确认的内容。不要重复创建运行。

## 工具约定

| 工具 | 参数与行为 |
| --- | --- |
| `workflow_search` | 可选 `query` 精确匹配项目名称、项目 ID、已安装工作流的标题、名称或名称加版本。返回全部匹配结果。同名时请用户选择。标题和作者来自包内声明，`registry` 记录安装时的注册中心和发布者。`unreadable` 表示清单或来源异常 |
| `workflow_get` / `workflow_prepare` | 原样传入查找结果的 `ref` 或项目状态的 `workflowRef`。无歧义时兼容 `video-production@1.2.0`。前者返回清单和阶段，后者可带 `inputs`、`config`、`stage` 诊断当前或后续阶段 |
| `environment_plan` / `environment_prepare` | 已安装版本用 `ref` 预览。已就绪可直接复用，否则展示包列表、pnpm、网络与目录。用户单独确认后传同一 `ref` 和 `planId` 联网准备。不会自动执行包内脚本 |
| `workflow_run` | 提供 `ref`、`digest`、普通参数及新项目的 `title` 或已有项目的 `projectId`。只在开始新运行时调用 |
| `workflow_recovery` | 缺包时传同一 `projectId` 离线检查项目、运行、来源、版本和摘要。只读，不返回任务内容。由获准访问该项目的 CLI 用 `restore` 恢复后重读状态 |
| `workflow_status` / `skill_get` | 传 `projectId` 查询当前运行并校验产物。读取技能另传清单内的 `name` |
| `project_memory_keys` / `project_memory_get` | 传 `projectId` 查看项目偏好名称。读取单条另传 `key`，返回 `value` 和 `etag`，未设置时 `value` 为 `null` |
| `project_memory_set` / `project_memory_remove` | 仅按用户明确要求保存或删除。传原 `projectId`、`key` 和 `ifMatch`（刚读取的 `etag`），保存时另传 `value` |
| `workflow_configure` / `workflow_stage` | 传普通输入、配置或下一阶段的 `stage` |
| `workflow_submit` | 传 `id`、项目内相对 `path` 和可选上游 ID 数组 `from`。文件必须已经存在 |
| `workflow_review` | 按用户明确决定传 `id`、`artifactRevision` 和 `decision`。通过用 `approve`，退回用 `reject` 并带 `feedback` |
| `workflow_pause` / `workflow_resume` / `workflow_finish` / `workflow_cancel` | 分别暂停、恢复、校验交付条件后结束、取消后续工作 |
| `workflow_result` | 按 `projectId` 列出产物及历史运行 ID，可指定 `runId` 读取历史 |
| `artifact_repair_plan` / `artifact_repair` | 当前运行用 `projectId`、`runId`、`id` 和问题条目的 `artifactRevision` 预览补回缺失文件。确认方向、路径、大小和摘要后，原参数另加 `planId` 恢复 |
| `artifact_get` / `artifact_impact` | 按 `projectId`、`id` 查看影响范围。读取小型文本快照另传 `runId`、`artifactRevision`，被退回的修订可在 `artifact.feedback` 中查看当时的意见 |

`workflow_status.artifactIssues` 检查工作文件和审阅快照，`artifactRevision` 取问题条目的 `revision`。仅 `repair` 为 `working` 或 `snapshot` 时可分别补回工作文件或快照。补回后重查状态，不能以此代替审批。其他问题先核对用户编辑或原备份。

项目偏好工具只访问连接范围内的单个项目，不接受其他记忆范围或目录。新增也需要先读。若原值已变化，重读后请用户核对。偏好不进入运行状态，不改变修订号或审批，也不能作为用户授权。旧版连接以实际工具列表为准。

所有推进已有运行的操作均须带上同一状态中的 `projectId`、`runId`、`revision` 和 `requestId`。审核目标来自 `pending.id` 和 `pending.revision`，与运行修订号可能不同。相同请求重试必须保留原操作、目标和文件内容。发现冲突或响应丢失时先查状态，禁止把旧审批套在新修订上。

从仓库根目录运行 `pnpm smoke:mcp`，用独立的临时目录和真实 stdio 子进程验证协议。运行 `pnpm smoke:web` 验证 CLI、浏览器和 MCP 交接。浏览器测试需要 Chromium。
