import type { bindProvider, listProjects, listProviders, openInstalled, prepareEnvironment, prepareWorkflow, previewLocalSpeech, searchWorkflows, status } from '@runwove/runtime-local'

export type Providers = Awaited<ReturnType<typeof listProviders>>
export type BindingPlan = Extract<Awaited<ReturnType<typeof bindProvider>>, { planId: string }>
export type SpeechPlan = Awaited<ReturnType<typeof previewLocalSpeech>>
export type Project = Awaited<ReturnType<typeof listProjects>>[number]
export interface Library {
  development?: boolean
  projects: Project[]
  workflows: Awaited<ReturnType<typeof searchWorkflows>>
}
export type Run = Awaited<ReturnType<typeof status>>
export type Artifact = Run['artifacts'][number]
export type Environment = Awaited<ReturnType<typeof prepareEnvironment>>
export type Plan = Awaited<ReturnType<typeof prepareWorkflow>>
export type Manifest = Awaited<ReturnType<typeof openInstalled>>['manifest']

if (location.hash.length > 1) {
  sessionStorage.setItem('local-token', location.hash.slice(1))
  history.replaceState(null, '', location.pathname)
}
const token = sessionStorage.getItem('local-token')

export async function request(path: string, init?: RequestInit) {
  const response = await fetch(`/api/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok)
    throw new Error((await response.json()).error ?? '请求失败，请刷新重试')
  return response
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return (await request(path, init)).json()
}

export function size(bytes: number) {
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1048576)
    return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1048576).toFixed(2)} MiB`
}
