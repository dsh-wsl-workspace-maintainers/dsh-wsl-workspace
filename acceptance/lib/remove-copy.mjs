import { rmSync } from 'node:fs'
import { basename } from 'node:path'

const dir = process.argv[2]
if (dir && /^dsh-drill-[A-Za-z0-9]+$/.test(basename(dir))) {
  rmSync(dir, { recursive: true, force: true })
}
