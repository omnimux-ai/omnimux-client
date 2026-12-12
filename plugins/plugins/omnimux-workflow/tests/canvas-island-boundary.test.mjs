import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const src = fileURLToPath(new URL('../src/', import.meta.url));

function isCanvasImport(path, from, root) {
  if (!path.startsWith('.')) return false;
  const target = resolve(dirname(from), path);
  const toCanvas = relative(resolve(root, 'canvas'), target);
  return toCanvas !== '..' && !toCanvas.startsWith('..' + sep) && !isAbsolute(toCanvas);
}

function importsFrom(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
    || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
    return node.arguments[0];
  }
}

/** Shared, host and React 18 code can only reach the React 19 island through its public bridge. */
export function canvasImportsFromOuterLayers(root) {
  const violations = [];
  for (const layer of ['shared', 'workflow', 'client']) {
    const layerDir = resolve(root, layer);
    for (const name of readdirSync(layerDir, { recursive: true }).sort()) {
      if (!/\.[cm]?[jt]sx?$/.test(name) || /\.test\.[cm]?[jt]sx?$/.test(name)) continue;
      const path = resolve(layerDir, name);
      const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
      function visit(node) {
        const imported = importsFrom(node);
        if (imported && ts.isStringLiteralLike(imported) && isCanvasImport(imported.text, path, root)) {
          violations.push(relative(root, path) + ' imports ' + imported.text);
        }
        ts.forEachChild(node, visit);
      }
      visit(file);
    }
  }
  return violations;
}

test('host, shared and React 18 source have no imports into the React 19 canvas island', () => {
  assert.deepEqual(canvasImportsFromOuterLayers(src), []);
});
