import { registerHooks } from 'node:module'
import './speech.mjs'

// No desktop credentials or operating system keyring in the isolated CI user.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@napi-rs/keyring') {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export class AsyncEntry { async setPassword() {} async getPassword() { return "test-placeholder" } }',
      }
    }
    return next(specifier, context)
  },
})
