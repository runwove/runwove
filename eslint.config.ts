import { antfu } from '@antfu/eslint-config'

export default antfu({
  vue: true,
  ignores: ['examples/**', 'packages/cli/web/**', '.runwove/**'],
})
