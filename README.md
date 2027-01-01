# Runwove

Runwove 是一个开发中的 AI 工作流封装库和开放平台。开发者把完成一项任务的方法封装成可复用的工作流，其他人可以直接运行，也可以将它组合到自己的工作流中。

## 本地试用

需要 Node.js 24.11+（24.x）或 26+，以及 pnpm。仓库中的 [视频制作样例](examples/video-production/runwove.yaml) 可直接校验和诊断。

```sh
pnpm install --frozen-lockfile
pnpm dev validate examples/video-production
pnpm dev doctor examples/video-production --input topic="Flash Share" --json
pnpm dev doctor examples/video-production --input topic="Flash Share" --stage narration --config voiceMode=none
```

`validate` 检查 v1 Host 清单、阶段和本地引用。`doctor` 按当前阶段区分阻塞项与稍后需要的配置。只做静态检查，不执行包中脚本或发起付费请求。示例默认启用语音合成，尚未接入的能力会在对应阶段报告缺口。普通字段可重复传入 `--input key=value` 和 `--config key=value`，不要传入密钥。

使用 `--json` 可供工作台解析。退出码 0 表示通过，1 表示命令或数据错误，2 表示当前阶段仍有阻塞项。运行 `pnpm check` 检查类型、代码风格和测试，`pnpm build` 构建后可用 `node packages/cli/bin/runwove.mjs --help` 查看命令。

## 产品方向

Runwove 规划了五类可复用资源。工作流（Workflow）组织任务，技能（Skill）提供专业方法，能力（Capability）约定输入、输出和可选特性，工具（Tool）执行操作，服务提供方（Provider）管理服务接入和账号配置。

例如，视频工作流可以要求语音合成支持个人音色和词级时间戳。作者可以推荐工具或指定实现。用户选择兼容的工具后，在本机授权它使用已有的服务连接。首期先用内置工具和少量官方服务验证这条路径，后续逐步开放独立资源发布。

首期优先支持 Host 模式。用户在 Codex、WorkBuddy 等工作台中通过 [Runwove Skill](https://github.com/runwove/skills) 选择订阅或本地工作流。当前会话负责创作和展示结果，Runwove Local 通过 CLI 或 MCP 管理包、环境、配置、项目进度和产物。

计划通过 `pnpm dlx runwove` 启动独立的本地 Web 应用。已安装且依赖齐备的本地工作流无需登录 Runwove Cloud。远程模型和其他外部服务仍可能需要联网与授权。

Runwove Cloud 计划部署在 Cloudflare 上，先负责发布、订阅、版本更新和分发。云端调度与设备 Connector 属于后续扩展。云端服务与 npm 包尚未上线。
