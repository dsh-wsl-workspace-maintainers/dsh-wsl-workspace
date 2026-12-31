// Preserve the full suite and use the structured node:test assertion, never
// a substring of TAP output (which can also contain stacks or loader errors).
export default async function * report(source) {
  const target = 'hostLacksSubagentGate is keyed to the release that removed the defect, and fails closed'
  const failures = []
  let passed = false
  for await (const { type, data } of source) {
    if (type === 'test:pass' && data.name === target && !data.skip && !data.todo) passed = true
    if (type === 'test:fail') failures.push(data)
  }
  const failed = failures[0]
  const cause = failed?.details.error?.cause
  const boundary = failures.length === 1 && failed.name === target
    && cause?.code === 'ERR_ASSERTION' && cause.message.split('\n')[0] === 'the release that removed the defect'
  yield JSON.stringify({
    id: 'variants.test.ts', ok: passed && failures.length === 0,
    assertion: boundary ? 'subagent-boundary' : undefined,
    reading: boundary ? { actual: cause.actual, expected: cause.expected, operator: cause.operator } : { failures: failures.length },
  }) + '\n'
}
