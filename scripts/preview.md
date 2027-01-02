# Runwove 本机预览版

这个目录包含四个本地 npm 包、依赖锁和官方 Runwove 入口技能。需要 Node.js 24.11+（24.x）或 26+ 和 pnpm 12。无需克隆源码、登录 Runwove 或配置模型。首次安装会从 npm 下载第三方依赖。

把目录解压到准备长期保留的位置。要在当前用户的工作台安装 Runwove Skill，在此目录依次执行以下命令。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run setup:skill
```

第二条命令在本机校验 CLI 包内的三份官方技能文档，并在 `~/.agents/skills/runwove` 安装技能和指向此目录的启动脚本。这一步无需联网，不改 MCP 配置，不自动安装工作流。只使用 CLI 时可跳过它。安装后请保留解压目录。

在支持该技能目录的工作台新开会话，选择 Runwove。可以先试试这句。

> 用 Runwove 内置视频示例，在当前目录新建「咖啡的一天」项目。关闭配音，先写一段 30 秒的口播稿，写完给我审阅。

工作台会先展示内置示例的安装计划。核对后确认，再开始创作。之后可以在新会话里说「用 Runwove 继续咖啡的一天」，无需提供路径或 ID。其他工作流可指定本地目录或 ZIP。

安装命令可以重复执行。如果你之前用 npm 或另一个预览目录安装过入口技能，看到可升级提示后，确认要换到当前位置时，在新目录运行 `pnpm exec runwove setup --upgrade`。它将旧技能保留在终端显示的备份目录，切换完成后新开会话即可。备份不包含旧 CLI，请先保留旧安装目录。

如果发现本地修改、额外文件、链接或无法识别的版本，命令会停止。请自行将已有的 `~/.agents/skills/runwove` 移到技能目录外备份，再执行 `pnpm run setup:skill`。卸载入口技能时移出该目录即可，本机项目和工作流仍保留。

新增 MiniMax 连接时可在本目录执行 `pnpm exec runwove provider add minimax`。请在打开的本机页面填写密钥，勿发给工作台。保存只建立连接，尚未授权项目或确认费用。需要试音时，工作台通过 `provider bind` 和 `provider sample` 分别打开授权和费用确认页。请核对项目、接收方、原文、音色和费用后再确认。若中断后有待核对回执，可让工作台调用 `provider reconcile` 打开核对页。核对账单和本机文件后才能解除等待，结果不明时不要重复试音。

管理本机服务时运行 `pnpm exec runwove`，打开输出的完整本机链接，请勿转发。默认进入「服务连接」。也可在「工作流」中导入内置视频示例并创建项目，选择 `none` 关闭配音。页面新建的项目默认保存在 `~/.runwove/projects/`。按 Ctrl+C 停止设置服务。

支持界面的工作流会在当前阶段的 `status --json` 中列出 `views`。工作台按需调用 `view <ID> --project <项目目录> --json`。临时页面提交或取消后，工作台重新读取项目状态。

工作流作者可在会话中指定已有工程，请 Runwove 先预览封装草稿。CLI 对应 `pnpm exec runwove import <原工程> --output <工程外新目录> --name <工作流名>`。确认计划后保存，补齐阶段和专业技能后试跑。分享前用 `pnpm exec runwove pack <源目录> --check` 核对入包文件和内容摘要。安装已经打包的 ZIP 使用 `install`。

[更多用法](https://github.com/runwove/runwove#readme)
