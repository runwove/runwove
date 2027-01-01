import type { Static, TProperties, TSchema } from '@sinclair/typebox'
import { Type as T } from '@sinclair/typebox'

const id = T.String({ pattern: '^[a-zA-Z][a-zA-Z0-9_-]{0,79}$' })
const name = T.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,79}$' })
const text = T.String({ minLength: 1, maxLength: 4096 })
const list = T.Array(text, { uniqueItems: true })
const scalar = T.Union([
  text,
  T.Number(),
  T.Boolean(),
])
const opt = T.Optional

function obj<P extends TProperties>(properties: P) {
  return T.Object(properties, { additionalProperties: false })
}

function map<T extends TSchema>(schema: T, key = id) {
  return T.Record(key, schema, { additionalProperties: false, maxProperties: 256 })
}

const condition = {
  requiredWhen: opt(T.Record(id, scalar, { minProperties: 1, additionalProperties: false })),
  stage: opt(id),
}

const field = {
  type: T.String({ pattern: '^(string|number|integer|boolean|array|object|file|directory|secret|credential|provider)$' }),
  title: text,
  description: opt(text),
  required: opt(T.Boolean()),
  default: opt(T.Unknown()),
  enum: opt(T.Array(scalar, { minItems: 1, uniqueItems: true })),
  minimum: opt(T.Number()),
  maximum: opt(T.Number()),
  ...condition,
}

const capability = obj({
  capability: opt(text),
  version: text,
  features: opt(list),
  recommended: opt(list),
  tool: opt(id),
  ...condition,
})

const artifact = obj({
  type: T.String({ pattern: '^(markdown|text|file|image|audio|video|archive)$' }),
  title: text,
  required: opt(T.Boolean()),
  stage: opt(id),
})

/** The supported v1 Host subset. Unsupported execution modes must fail closed. */
export const hostSchema = obj({
  schemaVersion: T.Literal(1),
  kind: T.Literal('workflow'),
  name,
  version: opt(text),
  title: opt(text),
  description: opt(text),
  license: opt(text),
  author: opt(text),
  tags: opt(list),
  runtime: obj({
    mode: T.Literal('host'),
  }),
  entry: text,
  skills: opt(map(text)),
  resources: opt(map(text)),
  tools: opt(map(obj({ entry: text, runtime: text }))),
  environment: opt(obj({
    node: opt(text),
    packageManager: opt(text),
    tools: opt(T.Array(obj({
      name,
      required: opt(T.Boolean()),
      stage: opt(id),
    }))),
  })),
  dependencies: opt(obj({
    packages: opt(obj({
      manifest: text,
      lockfile: text,
      stage: opt(id),
    })),
  })),
  requires: opt(obj({
    capabilities: opt(map(capability, T.String({ pattern: '^[a-zA-Z][a-zA-Z0-9._-]*$' }))),
  })),
  config: opt(map(obj({
    ...field,
    scope: T.Union([
      T.Literal('user'),
      T.Literal('workflow'),
      T.Literal('project'),
    ]),
    env: opt(T.String({ pattern: '^[A-Z_][A-Z0-9_]*$' })),
  }))),
  inputs: opt(map(obj(field))),
  permissions: opt(obj({
    filesystem: opt(obj({
      read: opt(list),
      write: opt(list),
    })),
    tools: opt(list),
    capabilities: opt(list),
    providers: opt(list),
  })),
  artifacts: opt(map(artifact)),
  outputs: opt(map(obj({ type: text, artifact: id }))),
})

export type HostManifest = Static<typeof hostSchema>
export type Field = NonNullable<HostManifest['inputs']>[string]
