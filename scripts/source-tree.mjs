import ts from 'typescript'

// Parse without executing the inspected module or loading its dependencies.
// Keep expressions inside template strings, exclude comments and examples.
export function inspectSource(file, text, visit) {
  function walk(node) {
    visit(node)
    ts.forEachChild(node, walk)
  }
  walk(ts.createSourceFile(file, text, ts.ScriptTarget.Latest))
}
