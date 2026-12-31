import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { disposableCopy, patch } from './mutate.mjs'

const REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const copy = disposableCopy(process.env.DSH_DRILL_ROOT ?? REPO_ROOT)
patch(copy.root, 'lib/client.js',
  'presetError || error ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {',
  'true ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {')
console.log(copy.root)
