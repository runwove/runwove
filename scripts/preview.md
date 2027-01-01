# Runwove 本机预览版

这个目录包含四个本地 npm 包。需要 Node.js 24.11+（24.x）或 26+ 和 pnpm 12。无需克隆源码、登录 Runwove 或配置模型。首次安装会从 npm 下载第三方依赖。

在解压后的目录中打开终端，依次执行下面的命令。

```sh
pnpm install --ignore-scripts
pnpm exec runwove --version
```

在工作台启用 [Runwove Skill](https://github.com/runwove/skills)，让它通过 Node.js 调用本目录下的 `node_modules/runwove/bin/runwove.mjs`。在会话中指定本地工作流目录或 ZIP 和项目位置，核对安装计划，之后可直接按项目名继续。MCP 可选。

新增 MiniMax 连接时可在本目录执行 `pnpm exec runwove provider add minimax`。请在打开的本机页面填写密钥，勿发给工作台。保存只建立连接，尚未授权项目或确认费用。需要试音时，工作台通过 `provider bind` 和 `provider sample` 分别打开授权和费用确认页。请核对项目、接收方、原文、音色和费用后再确认。若中断后有待核对回执，可让工作台调用 `provider reconcile` 打开核对页。核对账单和本机文件后才能解除等待，结果不明时不要重复试音。

管理本机服务时运行 `pnpm exec runwove`，打开输出的完整本机链接，请勿转发。默认进入「服务连接」。也可在「工作流」中导入内置视频示例并创建项目，选择 `none` 关闭配音。页面新建的项目默认保存在 `~/.runwove/projects/`。按 Ctrl+C 停止设置服务。

支持界面的工作流会在当前阶段的 `status --json` 中列出 `views`。工作台按需调用 `view <ID> --project <项目目录> --json`。临时页面提交或取消后，工作台重新读取项目状态。

[更多用法](https://github.com/runwove/runwove#readme)
