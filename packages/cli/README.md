# Runwove

通过本机浏览器、命令行或 MCP 工作台运行 AI 工作流。支持 Node.js 24.11+（24.x）或 26+。

从 npm 获取正式版本后，打开终端显示的本机链接。该链接含当前服务的访问凭证，请勿转发。

```sh
pnpm dlx runwove
```

1. 选择「查看视频示例」，核对包内容后导入。
2. 填写项目名称和主题。第一次体验可选择 `none` 跳过配音。
3. 在已安装 [Runwove Skill](https://github.com/runwove/skills) 的工作台中继续同名项目。回到浏览器刷新，审阅产物。

工作台用 `pnpm dlx runwove mcp` 启动 stdio 服务，使用与浏览器相同的本机数据目录。长期使用建议固定同一个版本。项目默认保存在 `~/.runwove/projects/`，无需云端账号。

```sh
pnpm dlx runwove --version
pnpm dlx runwove init my-article
pnpm dlx runwove dev my-article
pnpm dlx runwove pack my-article --output my-article.zip
```

[使用说明与源码](https://github.com/runwove/runwove#readme) · [MCP 配置](https://github.com/runwove/runwove/tree/main/packages/mcp)
