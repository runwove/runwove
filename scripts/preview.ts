import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { writePreview } from './packages'

await mkdir('dist', { recursive: true })
const directory = await mkdtemp(resolve('dist', 'preview-'))
await writePreview(directory)
console.log(`Preview directory: ${directory}`)
