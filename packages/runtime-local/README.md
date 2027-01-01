# @runwove/runtime-local

Runwove 本机运行时负责工作流包、环境检查、本地项目、审批和产物修订。要求 Node.js 24.11+（24.x）或 26+，使用 ESM。

```ts
import { diagnose, loadWorkflow } from '@runwove/runtime-local'

const workflow = await loadWorkflow('./my-article')
const report = await diagnose(workflow)
console.log(report.ready, report.findings)
```

预览导入使用 `prepareWorkflow`。向用户展示具体计划并获得确认后，将对应的 `planId` 交给 `installWorkflow`。安装工作流不会自动执行第三方代码。

[本地项目、工具授权与回执](https://github.com/runwove/runwove#readme)
