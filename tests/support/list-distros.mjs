// Run once per process. The parent selects native or scripted child_process
// before the shipped entry is imported. Importing the recorder alone is inert.
import { fakeArmed, fakeCalls } from './fake-child-process.mjs'
import { dialogRoute, listen } from './loopback.mjs'

const [route] = await dialogRoute('/api')
const server = await listen(route)
try {
  const { status, envelope, text } = await server.post({ method: 'listDistros' })
  if (envelope === undefined) throw new Error('Invalid listDistros response: ' + text)
  const calls = fakeCalls().map(({ file, args, matched }) => ({ file, args, matched }))
  console.log('PROBE:' + JSON.stringify({ status, envelope, armed: fakeArmed(), calls }))
} finally { server.close() }
