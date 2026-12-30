import { defineConfig } from 'tsdown'
import { builtinModules } from 'node:module'

/**
 * Standalone build for the dsh-wsl-workspace third-party plugin.
 *
 * Node half: the ESM entries (`lib/index.js` host plugin, `lib/shell.js` and
 * `lib/fs.js` service providers, plus the WSL world's relay, sandbox and search
 * pieces) with every `@deepseek-ai/*` and node builtin
 * external — at runtime they resolve from the harness's own dependency tree.
 * The preset installer references `lib/shell.js`/`lib/fs.js` by absolute path,
 * so those entry file names are load-bearing.
 *
 * Browser half: the closure-factory bundle the client registry serves
 * (`window.__ModuleLoader__.load`), externals restricted to the platform
 * module table exactly as the in-repo `clientBundle` preset does.
 */

const NODE_EXTERNALS = [/^@deepseek-ai\//, /^node:/, ...builtinModules]

const CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-web-react',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-attachment',
  '@deepseek-ai/dsh-client-schema-form',
  // Documented exemption: the snapshot-store engine the runtime exposes.
  '@deepseek-ai/dsh-client-runtime/client',
]

export default defineConfig([
  {
    name: 'dsh-wsl-workspace',
    entry: {
      index: 'src/index.ts',
      shell: 'src/shell.ts',
      fs: 'src/fs.ts',
      'wsl-relay': 'src/host/wsl-relay.ts',
      'wsl-sandbox': 'src/host/wsl-sandbox.ts',
      'wsl-search': 'src/host/wsl-search.ts',
      'wsl-jobs': 'src/host/wsl-jobs.ts',
      // The preset mounts the session bash tool by absolute path, like the shell and fs entries.
      'wsl-bash-tool': 'src/host/wsl-bash-tool.ts',
      // And the keyboard door beside it: the model-facing shape over the host's PTY registry.
      'wsl-terminal-tool': 'src/host/wsl-terminal-tool.ts',
      // The door's isolated terminal registry, whose owner-activity fence would otherwise
      // make a WSL session's permission mode unswitchable (issue #70).
      'wsl-terminal-backend': 'src/host/wsl-terminal-backend.ts',
      'wsl-terminal-service': 'src/host/wsl-terminal-service.ts',
      // And the world's own image read, mounted beside the `tool-fs` row whose `read_image`
      // registration cannot reach this realm (issue #54).
      'wsl-image-tool': 'src/host/wsl-image-tool.ts',
      // And the world's own subprocess runtime (issue #146), opt-in: it executes a tool's program
      // inside the distribution and delegates terminal allocation back to the host runtime.
      'wsl-subprocess': 'src/host/wsl-subprocess.ts',
      'wsl-worktree-router': 'src/host/wsl-worktree-router.ts',
      'wsl-worktree': 'src/host/wsl-worktree.ts',
      'wsl-forge-panel': 'src/host/wsl-forge-panel.ts',
    },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    sourcemap: true,
    external: NODE_EXTERNALS,
  },
  {
    name: 'dsh-wsl-workspace/client',
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'es2024',
    dts: false,
    clean: false,
    sourcemap: true,
    external: CLIENT_EXTERNALS,
    // The isolated release build links node_modules into its temporary copy.
    // Use logical dependency paths in comments and maps in both builds.
    inputOptions: { resolve: { symlinks: false } },
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: 'window.__ModuleLoader__.load({ id: "dsh-wsl-workspace", factory: (require) => {',
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
