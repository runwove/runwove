# Runwove 本机预览版

这个目录包含四个本地 npm 包。需要 Node.js 24.11+（24.x）或 26+ 和 pnpm 12。无需克隆源码、登录 Runwove 或配置模型。首次安装会从 npm 下载第三方依赖。

在解压后的目录中打开终端，依次执行下面的命令。

```sh
pnpm install --ignore-scripts
pnpm exec runwove --version
pnpm exec runwove
```

打开输出的完整本机链接，不要转发。选择「查看视频示例」并导入，填写主题，配音方式选 `none`。项目默认保存在 `~/.runwove/projects/`，关闭终端前按 Ctrl+C 停止服务。下次在本目录执行 `pnpm exec runwove` 即可继续。

要让 AI 接手项目，请安装 [Runwove Skill](https://github.com/runwove/skills)，将工作台的 MCP 启动程序设为 `node`，参数依次为本目录下 `node_modules/runwove/bin/runwove.mjs` 的绝对路径和 `mcp`。浏览器和工作台使用同一系统用户及同一 Runwove 数据目录。告诉工作台“继续本地项目「项目名称」，先写一版文稿给我审阅”。

[更多用法](https://github.com/runwove/runwove#readme)
