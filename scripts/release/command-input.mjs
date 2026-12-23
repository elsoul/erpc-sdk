// Where a command of a release workflow gets its input: one mode argument, and the environment.

import { fail } from './checks.mjs'

export const env = name => {
  const value = process.env[name]
  if (value === undefined) fail(`Missing ${name}`)
  return value
}

export const requireExactInternalMode = (arguments_, mode) => {
  if (arguments_.length !== 1 || arguments_[0] !== mode) {
    fail(`${mode} accepts exactly one mode argument`)
  }
}

export const releaseSetExecutionContextFromEnv = () => ({
  repository: env('REPOSITORY'),
  repositoryId: env('REPOSITORY_ID'),
  eventName: env('EVENT_NAME'),
  eventRef: env('EVENT_REF'),
  eventSha: env('EVENT_SHA'),
  expectedCommit: env('EXPECTED_COMMIT'),
  checkoutHead: env('CHECKOUT_HEAD'),
  checkoutStatus: env('CHECKOUT_STATUS'),
  workflowRef: env('WORKFLOW_REF'),
  workflowSha: env('WORKFLOW_SHA'),
})

export const optionalReleaseSetEnv = name => process.env[name] === undefined || process.env[name] === '' ? undefined : process.env[name]
