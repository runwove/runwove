# Runwove

在常用 AI 工作台中用 [Runwove Skill](https://github.com/runwove/skills) 和本机 CLI 运行工作流、审阅和续做。支持 Node.js 24.11+（24.x）或 26+。

当前为早期试用版，接口和本机数据格式可能调整。配置本机服务时运行下方命令，打开终端显示的本机链接。该链接含当前服务的访问凭证，请勿转发。

```sh
pnpm dlx runwove
```

使用稳定安装的 CLI 时，执行 `runwove setup` 可为当前用户安装官方入口技能。它离线校验 CLI 自带的三份 Markdown，写入 `~/.agents/skills/runwove`，在该目录生成指向本机 CLI 的启动脚本。也可用 `--source <技能目录>` 提供对应的本地副本。请保留 CLI 安装位置，避免依赖临时 dlx 缓存。

CLI 升级或搬迁后，从新位置再次执行 `runwove setup`。若提示可升级，确认后执行 `runwove setup --upgrade`。成功后保留原技能备份，重开工作台会话即可。备份只包含入口技能和启动脚本。发现本地修改、额外文件、链接或未知版本时停止，请自行移出备份。

可以让工作台从内置视频示例开始。用 `runwove install builtin:video-production --json` 预览，确认后在同一命令附加 `--allow <planId>`。

安装后，工作台可用 `runwove list 视频制作 --json` 按标题、包名或名称加版本精确查找。多个结果时展示安装来源、作者、版本和摘要供用户选择。使用查找结果的完整 `ref` 运行 `runwove inspect local:<ref> --json` 核对清单、阶段与摘要。版本以查询结果为准。启动新运行时给 `run` 附加 `--digest <完整摘要>` 可防止误用替换后的包。已有项目用 `project list` 和 `status --verify` 继续。

无参数启动默认打开「服务连接」。在「工作流」可导入示例和本地 ZIP。工作台通过 `status --json` 查询进度，需要表单或媒体预览时调用 `view <ID> --project <目录> --json`，提交或取消后回到同一会话。普通操作无需打开网页。

新增 MiniMax 连接时工作台可调用 `provider add minimax --json`。密钥仅在平台的本机页面填写。命令返回连接标识，工作台按需调用 `provider bind` 和 `provider sample`，分别打开项目授权和单次试音确认页。试音按行从已审快照取原文，命令行无需传递文稿。结果不明且存在未决回执时，工作台可用 `provider reconcile` 打开核对页。解除等待不会重发试音。

按需使用 `pnpm dlx runwove mcp` 启动 stdio 服务，使用与浏览器相同的本机数据目录。长期使用建议固定同一个版本。项目默认保存在 `~/.runwove/projects/`，无需云端账号。

```sh
pnpm dlx runwove --version
pnpm dlx runwove init my-article
pnpm dlx runwove dev my-article
pnpm dlx runwove pack my-article --check
pnpm dlx runwove pack my-article --output my-article.zip
```

创建模板时如需发布信息，先检查 `runwove --help` 是否列出 `init` 的 `--author` 和 `--license`。两者均可省略。作者填写不带 @ 的账号名，许可由作者选择。也可稍后在 `runwove.yaml` 顶层补齐。用 `runwove publish my-article --check` 离线检查，创建和检查都不会上传文件。

作者可以用 `runwove import ./existing --output ./draft --name coffee-video` 预览已有工程的工作流草稿。确认后追加 `--allow <planId>`，只在新目录保存。原工程脚本不执行，原文、凭据与历史产物不复制。补齐技能占位说明、审核流程和产物后，再用 `runwove dev ./draft` 调试。用 `pack --check --json` 核对待分享文件，打包时可以附加 `--allow <digest>` 锁定已核对的内容。

项目缺包时先执行 `runwove restore --project <目录> --json` 离线查找原包。找不到时可用 `--source <原目录或 ZIP>` 恢复普通导入，或用 `--registry` 从原订阅下载。核对预览后加 `--allow <planId>`，详见[恢复项目原包](https://github.com/runwove/runwove#恢复项目原包)。

Runwove Cloud 已开放邀请内测。审核者只需浏览器。作者和读者请先阅读[接入、发布和订阅](https://github.com/runwove/runwove#注册中心联调)。使用内测版时，用 `pnpm dlx runwove@next --version` 核对版本，使用 `npm install --global runwove@next` 安装，再执行 `runwove setup`。核对「工作台」显示的站点和邀请人提供的 HTTPS 地址。只使用站点来源，勿传入邀请链接。运行 `runwove login <可信来源>`，在浏览器核对登录码后用 `runwove whoami` 查看身份，`runwove logout` 退出。需要内测账号和可用的系统密钥环。普通本机项目无需注册中心。

安装已订阅版本时，若 `runwove --help` 列出 `install <版本链接>`，可用 `runwove install <版本链接> --json` 预览当前登录站点的固定版本。旧版用 `runwove install cloud:<版本ID> --json`。核对来源和权限后，在原命令追加本次安装的 `--allow <planId>`。订阅和安装分别确认。

[使用说明与源码](https://github.com/runwove/runwove#readme) · [MCP 配置](https://github.com/runwove/runwove/tree/main/packages/mcp)
