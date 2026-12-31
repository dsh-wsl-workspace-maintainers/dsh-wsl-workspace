import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { emit } from './oracle.mjs'

export async function runProbe(id, fn) {
  try {
    const reading = await fn()
    emit(id, { ok: true, reading })
  } catch (error) {
    emit(id, { ok: false, error: error.message, assertion: error.assertion, reading: error.reading ?? null })
    process.exitCode = 1
  } finally {
    process.exit(process.exitCode ?? 0)
  }
}

export const ROOT = process.env.DSH_DRILL_ROOT
  ?? dirname(dirname(dirname(fileURLToPath(import.meta.url))))
