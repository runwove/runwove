import { installWorkflow, prepareWorkflow } from '@runwove/runtime-local'

export async function installFixture(source = 'examples/video-production') {
  const plan = await prepareWorkflow(source)
  return installWorkflow(source, plan.planId)
}
