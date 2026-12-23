// Taking the shell script of one step out of a workflow, so that a test can run it.

import assert from 'node:assert/strict'

const dedent = source => {
  const lines = source.split(/\r?\n/)
  const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.match(/^\s*/)[0].length))
  return lines.map(line => line.slice(indent)).join('\n')
}

export const extractWorkflowRunBlock = (workflow, stepName) => {
  const start = workflow.indexOf(`- name: ${stepName}`)
  assert.notEqual(start, -1, `missing workflow step ${stepName}`)
  const step = workflow.slice(start)
  const runStart = step.indexOf('run: |')
  const afterRun = step.slice(runStart + 'run: |'.length + 1)
  return dedent(afterRun.slice(0, afterRun.indexOf('\n      - name:')))
}

export const extractWorkflowHeredoc = (workflow, marker, terminator) => {
  const start = workflow.indexOf(marker)
  assert.notEqual(start, -1, `missing workflow heredoc ${marker}`)
  const bodyStart = workflow.indexOf('\n', start) + 1
  const endMatch = workflow.slice(bodyStart).match(new RegExp(`\\n\\s*${terminator}\\s*(?:\\n|$)`))
  assert.notEqual(endMatch, null, `unterminated workflow heredoc ${marker}`)
  return dedent(workflow.slice(bodyStart, bodyStart + endMatch.index))
}

export const extractWorkflowCurlInvocations = workflow => {
  const lines = workflow.split(/\r?\n/)
  const invocations = []
  for (let index = 0; index < lines.length; index += 1) {
    const firstLine = lines[index].trim()
    if (
      !firstLine.startsWith('HTTP_STATUS="$(curl ') &&
      !firstLine.startsWith('curl ')
    ) {
      continue
    }
    const command = [firstLine]
    while (command.at(-1).endsWith('\\')) {
      index += 1
      assert.notEqual(lines[index], undefined, 'truncated workflow curl invocation')
      command.push(lines[index].trim())
    }
    invocations.push(command.join('\n'))
  }
  return invocations
}
