# Runwove

Runwove 是一个规划中的 AI 工作流封装库和开放平台。开发者把完成一项任务的方法封装成可复用的工作流，其他人可以直接运行，也可以将它组合到自己的工作流中。

首期优先支持 Host 模式。用户在 Codex、WorkBuddy 等工作台中通过 [Runwove Skill](https://github.com/runwove/skills) 选择订阅或本地工作流。当前会话负责创作和展示结果，Runwove Local 通过 CLI 或 MCP 管理包、环境、配置、项目进度和产物。

计划通过 `pnpm dlx runwove` 启动独立的本地 Web 应用。已安装且依赖齐备的本地工作流无需登录 Runwove Cloud。远程模型和其他外部服务仍可能需要联网与授权。

Runwove Cloud 计划部署在 Cloudflare 上，先负责发布、订阅、版本更新和分发。云端调度与设备 Connector 属于后续扩展。以上接口均处于设计阶段。
