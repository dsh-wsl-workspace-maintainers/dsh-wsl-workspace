// The build gate and plane-log verifier must agree on the declared
// tsdown entries. A hyphenated entry such as wsl-search isn't a chunk.
let cached

export async function libEntryNames() {
  if (cached) return cached
  // A module-relative import works with Windows drives and arbitrary cwd.
  const { default: config } = await import('../../tsdown.config.ts').catch(error => {
    throw new Error(`lib-entries: cannot import tsdown.config.ts to derive the entry list (${error}); `
      + 'install build dependencies (`npm ci`) before running entry-count gates')
  })
  const names = [config].flat().flatMap(build => Object.keys(build.entry ?? {}))
  if (!names.length) throw new Error('lib-entries: tsdown.config.ts declares no entry points — refusing to report a floor of 0')
  cached = Array.from(new Set(names), name => name + '.js')
  return cached
}

export async function entryFor(key) {
  const file = key.endsWith('.js') ? key : key + '.js'
  return (await libEntryNames()).includes(file) ? file : undefined
}

export async function isLibEntry(name) {
  return (await entryFor(name)) !== undefined
}
