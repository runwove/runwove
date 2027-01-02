import type { Action, Installation } from '@runwove/runtime-local'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { artifactImpact, createProject, listArtifacts, listRuns, readSkill, repairArtifact, showArtifact, startRun, status, updateRun } from '@runwove/runtime-local'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFixture } from './fixtures'

let dir: string
let root: string
let pin: Installation
let current: Awaited<ReturnType<typeof status>>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'runwove-run-'))
  root = join(dir, 'Flash Share')
  vi.stubEnv('RUNWOVE_HOME', join(dir, 'home'))
  pin = await installFixture()
  await createProject(root)
  current = await startRun(root, pin, {
    inputs: { topic: 'Flash Share' },
  })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

function send(action: Action) {
  return updateRun(root, { revision: current.revision, requestId: current.requestId, action })
}

async function act(action: Action) {
  current = await send(action)
  return current
}

const submit = { type: 'submit', id: 'script', path: '文稿.md' } as const

it('resumes a pending review without changing project identity or losing the pinned workflow', async () => {
  expect(current.status).toBe('waiting_host')
  expect(current.task?.instructions).toContain('口播稿')
  expect(await readSkill(root, 'writing')).toContain('编写短视频')
  await expect(readSkill(root, '../other')).rejects.toThrow()
  await expect(startRun(root, pin)).rejects.toThrow(/未结束/)
  await writeFile(join(root, submit.path), '开头')
  await act(submit)
  const { runId, pending } = current
  expect(current.status).toBe('waiting_user')
  expect((await act({ type: 'pause' })).status).toBe('paused')
  await expect(send({ type: 'approve' })).rejects.toThrow(/恢复/)
  current = await status(root)
  expect(await act({ type: 'resume' })).toMatchObject({ runId, pending, status: 'waiting_user' })
  expect((await act({ type: 'reject', feedback: '请重写' })).feedback).toBe('请重写')
  await act({ type: 'cancel' })
  await expect(send({ type: 'resume' })).rejects.toThrow(/结束/)
  const next = await startRun(root, pin)
  expect(next.runId).not.toBe(runId)
  expect(next.status).toBe('waiting_user')
  expect(await readFile(join(root, '.runwove/history', `${runId}.json`), 'utf8')).toContain('cancelled')
})

it('keeps each rejection with its revision across stages, retries and archived runs', async () => {
  const { runId } = current
  await writeFile(join(root, submit.path), '第一稿')
  const first = (await act(submit)).pending!
  const reject = { type: 'reject', feedback: '修改开头' } as const
  const saved = await send(reject)
  await expect(send({ ...reject, feedback: '改标题' })).rejects.toThrow(/不同内容/)
  expect(await act(reject)).toMatchObject({ revision: saved.revision, feedback: reject.feedback })
  await act({ type: 'pause' })
  expect((await act({ type: 'resume' })).feedback).toBe(reject.feedback)
  expect((await act({ type: 'stage', stage: 'storyboard' })).feedback).toBeUndefined()
  expect((await act({ type: 'stage', stage: 'script' })).feedback).toBe(reject.feedback)

  await writeFile(join(root, submit.path), '第二稿')
  const next = await act(submit)
  expect(next.feedback).toBeUndefined()
  expect(next.pending?.feedback).toBeUndefined()
  await act({ type: 'reject', feedback: '缩短结尾' })
  await act({ type: 'cancel' })
  expect((await startRun(root, pin)).feedback).toBeUndefined()
  expect((await listArtifacts(root, runId)).artifacts.map(item => item.feedback)).toEqual(['修改开头', '缩短结尾'])
  expect(await showArtifact(root, 'script', first.revision, { runId })).toMatchObject({
    content: '第一稿',
    artifact: { status: 'rejected', feedback: '修改开头' },
  })
})

it('reads legacy feedback without rewriting state until the next mutation', async () => {
  await writeFile(join(root, submit.path), '第一稿')
  await act(submit)
  await act({ type: 'reject', feedback: '重写' })
  const file = join(root, '.runwove/state.json')
  const legacy = JSON.parse(await readFile(file, 'utf8'))
  delete legacy.artifacts[0].feedback
  legacy.stage = 'storyboard'
  const original = JSON.stringify(legacy)
  await writeFile(file, original)
  const restored = await status(root, true)
  expect(restored.feedback).toBeUndefined()
  expect(restored.artifacts[0]?.feedback).toBe('重写')
  expect(await readFile(file, 'utf8')).toBe(original)
  await act({ type: 'stage', stage: 'script' })
  await writeFile(join(root, submit.path), '第二稿')
  await act(submit)
  const persisted = JSON.parse(await readFile(file, 'utf8'))
  expect(persisted.feedback).toBeUndefined()
  expect(persisted.artifacts[0].feedback).toBe('重写')
  expect(persisted.artifacts[1].feedback).toBeUndefined()
})

it('serializes duplicate writers and rejects stale or changed payloads', async () => {
  await writeFile(join(root, submit.path), '初稿')
  const [first, second] = await Promise.all([
    send(submit),
    send(submit),
  ])
  expect(second.receipt).toEqual(first.receipt)
  expect(second.revision).toBe(2)
  expect(second.artifacts).toHaveLength(1)
  await expect(send({ type: 'cancel' })).rejects.toThrow(/不同内容/)
  await writeFile(join(root, submit.path), '已编辑')
  await expect(send(submit)).rejects.toThrow(/不同内容/)
  current = await status(root, true)
  expect(current.modified).toEqual(['script'])
  await expect(send({ type: 'approve' })).rejects.toThrow(/已修改/)
  await expect(updateRun(root, {
    requestId: current.requestId,
    revision: 1,
    action: { type: 'approve' },
  })).rejects.toThrow(/过期/)
})

it('invalidates dependent approvals on rewrite and preserves the old bytes', async () => {
  await writeFile(join(root, submit.path), '初稿')
  const old = (await act(submit)).pending!
  await act({ type: 'approve' })
  await act({ type: 'stage', stage: 'storyboard' })
  await writeFile(join(root, '分镜.md'), '镜头')
  await act({
    type: 'submit',
    id: 'storyboard',
    path: '分镜.md',
    from: ['script'],
  })
  await act({ type: 'approve' })
  const preview = await artifactImpact(root, 'script')
  expect(preview.affected.map(item => [item.id, item.via])).toEqual([
    ['script', []],
    [
      'storyboard',
      ['script'],
    ],
  ])
  expect(await status(root)).toMatchObject({ revision: current.revision, requestId: current.requestId })
  await act({ type: 'stage', stage: 'script' })
  await writeFile(join(root, submit.path), '第二版')
  await act(submit)
  expect(current.artifacts.map(item => item.status)).toEqual(['stale', 'stale', 'pending'])
  expect(current.artifacts.filter(item => item.status === 'stale').map(item => item.revision))
    .toEqual(preview.affected.map(item => item.revision))
  expect(await showArtifact(root, 'script', old.revision)).toMatchObject({ content: '初稿' })
  await act({ type: 'approve' })
  await expect(send({ type: 'finish' })).rejects.toThrow(/缺少/)
})

it('validates configuration and paths before committing a revision', async () => {
  await expect(send({ ...submit, path: '../文稿.md' })).rejects.toThrow(/路径/)
  await expect(send({ ...submit, path: '.runwove/state.json' })).rejects.toThrow(/隐藏/)
  await symlink(dir, join(root, 'outside'), 'junction')
  await expect(send({ ...submit, path: 'outside/data.md' })).rejects.toThrow(/链接/)
  expect((await status(root)).revision).toBe(1)
  expect((await act({ type: 'stage', stage: 'narration' })).status).toBe('waiting_user')
  await expect(send({
    type: 'configure',
    options: {
      config: { voiceSpeed: -1 },
    },
  })).rejects.toThrow(/voiceSpeed/)
  expect((await act({
    type: 'configure',
    options: {
      config: { voiceMode: 'none' },
    },
  })).status).toBe('waiting_host')
})

it('keeps approvals from unrelated stages when a scoped setting changes', async () => {
  await writeFile(join(root, submit.path), '初稿')
  await act(submit)
  await act({ type: 'approve' })
  await act({
    type: 'configure',
    options: {
      config: { voiceSpeed: 1.4 },
    },
  })
  expect(current.artifacts[0]?.status).toBe('approved')
  await act({ type: 'cancel' })
  const next = await startRun(root, pin)
  expect(next.config.voiceSpeed).toBe(1.4)
})

it('rejects a renamed non-media file even if the extension matches', async () => {
  await act({
    type: 'configure',
    options: {
      config: { voiceMode: 'none' },
    },
  })
  await act({ type: 'stage', stage: 'narration' })
  await writeFile(join(root, 'voice.wav'), 'renamed')
  await expect(send({ type: 'submit', id: 'voicePreview', path: 'voice.wav' })).rejects.toThrow(/文件头/)
  expect((await status(root)).artifacts).toHaveLength(0)
})

it('reads exact revisions after archival without disclosing run inputs or changing the new run', async () => {
  await writeFile(join(root, submit.path), '初稿')
  const old = await act(submit)
  await act({ type: 'cancel' })
  const next = await startRun(root, pin, {
    inputs: { topic: 'new topic' },
  })
  expect(await listRuns(root)).toEqual({
    projectId: next.projectId,
    current: next.runId,
    archived: [old.runId],
  })
  const archive = await listArtifacts(root, old.runId)
  expect(archive.artifacts).toEqual(old.artifacts)
  expect(archive).not.toHaveProperty('inputs')
  expect(archive).not.toHaveProperty('requestId')
  await expect(listArtifacts(root, '../state')).rejects.toThrow(/运行 ID/)
  await expect(showArtifact(root, 'script', old.revision)).rejects.toThrow(/未找到/)
  const options = { runId: old.runId, output: '原稿.md' }
  await showArtifact(root, 'script', old.revision, options)
  expect(await readFile(join(root, options.output), 'utf8')).toBe('初稿')
  await writeFile(join(root, options.output), '已改动')
  await expect(showArtifact(root, 'script', old.revision, options)).rejects.toThrow(/EEXIST/)
  expect((await showArtifact(root, 'script', old.revision, { runId: old.runId }))).toMatchObject({ content: '初稿' })
  expect(await status(root)).toEqual(next)
})

it('refuses unsafe paths, mismatched IDs and corrupt snapshots before publishing a copy', async () => {
  await writeFile(join(root, submit.path), 'old')
  await act(submit)
  const { revision, pending } = current
  for (const output of [
    '../other.md',
    'other/old.md',
    '.hidden.md',
    'script.sh',
    submit.path,
  ])
    await expect(showArtifact(root, 'script', revision, { output })).rejects.toThrow()
  await expect(showArtifact(root, 'storyboard', revision)).rejects.toThrow(/未找到/)
  const file = join(root, '.runwove/objects', pending!.digest)
  await chmod(file, 0o600)
  await writeFile(file, 'bad')
  await expect(showArtifact(root, 'script', revision)).rejects.toThrow(/损坏/)
  await expect(showArtifact(root, 'script', revision, { output: 'copy.md' })).rejects.toThrow(/损坏/)
  await expect(readFile(join(root, 'copy.md'))).rejects.toThrow(/ENOENT/)
})

it('binds review receipts to the run and exact artifact even after pause and resume', async () => {
  await writeFile(join(root, submit.path), '待审文本')
  await act(submit)
  const review = { id: 'script', revision: current.pending!.revision }
  await act({ type: 'pause' })
  await act({ type: 'resume' })
  const request = {
    ...current,
    action: { type: 'approve' as const },
    review,
  }
  await expect(updateRun(root, { ...request, runId: 'another' })).rejects.toThrow(/已更换/)
  await expect(updateRun(root, {
    ...request,
    review: { ...review, revision: current.revision },
  })).rejects.toThrow(/待审产物/)
  const approved = await updateRun(root, request)
  expect(approved.pending).toBeUndefined()
  expect((await updateRun(root, request)).receipt).toEqual(approved.receipt)
  await expect(updateRun(root, {
    ...request,
    review: { ...review, id: 'other' },
  })).rejects.toThrow(/请求已处理/)
})

it('repairs missing copies without advancing a review or linking the working file to its snapshot', async () => {
  const path = join(root, submit.path)
  await writeFile(path, '同一稿')
  const { pending, runId } = await act(submit)
  const { digest, id, revision } = pending!
  const object = join(root, '.runwove/objects', digest)
  await rm(object)
  expect((await status(root, true)).artifactIssues).toMatchObject([
    {
      id,
      working: 'ok',
      snapshot: 'missing',
      repair: 'snapshot',
    },
  ])
  await expect(send({ type: 'approve' })).rejects.toThrow(/快照/)
  const preview = await repairArtifact(root, id, revision, { runId })
  expect(preview).toMatchObject({ status: 'preview', repair: 'snapshot', digest })
  await expect(stat(object)).rejects.toThrow(/ENOENT/)
  await act({ type: 'pause' })
  await expect(repairArtifact(root, id, revision, { allow: preview.planId })).rejects.toThrow(/重新预览/)
  const paused = await repairArtifact(root, id, revision)
  await writeFile(path, '已变更')
  await expect(repairArtifact(root, id, revision, { allow: paused.planId })).rejects.toThrow(/来源内容已变化/)
  await expect(stat(object)).rejects.toThrow(/ENOENT/)
  await writeFile(path, '同一稿')
  const state = join(root, '.runwove/state.json')
  const bytes = await readFile(state)
  const result = await repairArtifact(root, id, revision, { runId, allow: paused.planId })
  expect(result.status).toBe('repaired')
  expect(await readFile(state)).toEqual(bytes)
  expect((await status(root, true)).pending).toEqual(pending)
  expect((await stat(object)).ino).not.toBe((await stat(path)).ino)
  await act({ type: 'resume' })
  await act({ type: 'approve' })
  await rm(path)
  const missing = await status(root, true)
  expect(missing.modified).toEqual([id])
  expect(missing.status).toBe('waiting_user')
  const file = await repairArtifact(root, id, revision)
  expect(file.repair).toBe('working')
  await writeFile(path, '保留用户新稿')
  await expect(repairArtifact(root, id, revision, { allow: file.planId })).rejects.toThrow(/不覆盖/)
  expect(await readFile(path, 'utf8')).toBe('保留用户新稿')
  await rm(path)
  await repairArtifact(root, id, revision, { allow: file.planId })
  expect(await readFile(path, 'utf8')).toBe('同一稿')
  await writeFile(path, '重新编辑')
  expect(await readFile(object, 'utf8')).toBe('同一稿')
})

it('refuses damaged copies, symlink parents and repairs against an old run', async () => {
  const folder = join(root, '文档')
  await mkdir(folder)
  const path = join(folder, submit.path)
  await writeFile(path, 'aaa')
  const { pending, runId } = await act({ ...submit, path: '文档/文稿.md' })
  const { digest, id, revision } = pending!
  const object = join(root, '.runwove/objects', digest)
  await chmod(object, 0o600)
  await writeFile(object, 'bbb')
  expect((await status(root, true)).artifactIssues[0]).toMatchObject({ snapshot: 'invalid', repair: null })
  await expect(repairArtifact(root, id, revision)).rejects.toThrow(/不覆盖/)
  await expect(send({ type: 'approve' })).rejects.toThrow(/快照/)
  await rm(path)
  await expect(repairArtifact(root, id, revision)).rejects.toThrow(/不覆盖/)
  await writeFile(object, 'aaa')
  const plan = await repairArtifact(root, id, revision)
  const outside = join(dir, 'outside')
  await rename(folder, outside)
  await expect(repairArtifact(root, id, revision)).rejects.toThrow(/不覆盖/)
  await symlink(outside, folder)
  await expect(repairArtifact(root, id, revision, { allow: plan.planId })).rejects.toThrow(/不覆盖/)
  await expect(stat(join(outside, submit.path))).rejects.toThrow(/ENOENT/)
  await act({ type: 'reject', feedback: '重写' })
  await expect(repairArtifact(root, id, revision)).rejects.toThrow(/当前待审/)
  await act({ type: 'cancel' })
  await startRun(root, pin)
  await expect(repairArtifact(root, id, revision, { runId })).rejects.toThrow(/运行已更换/)
})
