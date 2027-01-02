# @runwove/runtime-local

Runwove 本机运行时负责工作流包、环境检查、本地项目、审批和产物修订。要求 Node.js 24.11+（24.x）或 26+，使用 ESM。

```ts
import { diagnose, loadWorkflow } from '@runwove/runtime-local'

const workflow = await loadWorkflow('./my-article')
const report = await diagnose(workflow)
console.log(report.ready, report.findings)
```

工作台使用 `searchWorkflows(query)` 按清单标题、包名或名称加版本精确匹配本机安装。仅需固定标识和摘要时用 `listWorkflows()`，不解析清单。选定后用查找结果的 `ref` 调用 `inspectInstalled(ref)` 校验包并读取清单和阶段。用 `findInstalled(ref, digest)` 核对之前看到的摘要，再将固定标识交给 `startRun`。同名候选不能自动取第一项。

注册中心客户端在校验版本、发布者与摘要后，调用 `prepareWorkflow(source, registry)` 和 `installWorkflow(source, planId, registry)`，传入相同的 `{ origin, author }`。这两个值由可信客户端提供，运行时不会向服务发请求。普通目录与 ZIP 导入省略该参数，不能用清单内的作者声明冒充来源。使用 `installationRef(pin)` 获取指定来源的完整本机标识。

已有项目用 `projectPackage(project)` 离线核对当前运行固定的包。返回 `ready` 或 `missing`，发现同版本冲突或安装损坏时抛错。缺包时用 `retainedPackage(workflow)` 查找卸载保留的本机目录，再用 `prepareWorkflow` 校验内容。安装前核对完整标识、摘要、项目和运行修订。

预览导入使用 `prepareWorkflow`。向用户展示具体计划并获得确认后，将对应的 `planId` 交给 `installWorkflow`。安装工作流不会自动执行第三方代码。

打包前用 `checkPackage(source)` 核对文件清单、大小、内容摘要与问题位置。确认内容后调用 `packWorkflow(source, output, report.digest)`。不传摘要时也会检查待写入的文件。作者仍需人工排除私密资料。

作者使用 `importWorkflow(source, { name, output })` 只读预览现有工程的清单、阶段与技能占位文件。核对 `found` 和 `files`，作者确认后在同一组选项中传入 `allow: plan.planId`。保存时重新检查输入，只在原工程之外的新目录写入，返回 `saved: true`。

[本地项目、工具授权与回执](https://github.com/runwove/runwove#readme)
