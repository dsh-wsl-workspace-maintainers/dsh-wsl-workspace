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

// The unit closure also follows type-only edges. A packed runtime only
// needs the imports that survive compilation, including late import().
export function moduleImports(file, text, { runtime = false } = {}) {
  const imports = []
  inspectSource(file, text, node => {
    const dynamic = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
    if (runtime && (node.importClause?.isTypeOnly || node.isTypeOnly)) return
    const specifier = dynamic ? node.arguments[0]
      : ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined
    if (specifier && ts.isStringLiteralLike(specifier)) imports.push({ specifier: specifier.text, dynamic })
  })
  return imports
}
