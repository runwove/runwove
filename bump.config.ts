import { defineConfig } from 'bumpp'

export default defineConfig({
  recursive: true,
  sign: true,
  commit: 'chore: release v{version}',
  tag: 'v{version}',
  noGitCheck: false,
})
