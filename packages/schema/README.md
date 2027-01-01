# @runwove/schema

解析与校验 Runwove v1 Host 工作流清单。要求 Node.js 24.11+（24.x）或 26+，使用 ESM。

```ts
import { readFile } from 'node:fs/promises'
import { parseManifest } from '@runwove/schema'

const workflow = parseManifest(await readFile('runwove.yaml', 'utf8'))
console.log(workflow.name)
```

清单校验不读取引用文件。需要检查实际目录时使用 [本地运行时](https://github.com/runwove/runwove/tree/main/packages/runtime-local)。
