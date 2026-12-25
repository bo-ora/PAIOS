import { readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";

import ts from "typescript";

/** The reads of `knowledge/records.ts` that look into every chat at once. */
const unscopedReads = ["searchRecords", "listRecords", "getRecord"];

/** A source tree as the compiler sees it, with the declarations looked for. */
interface SourceTree {
  folder: string;
  program: ts.Program;
  checker: ts.TypeChecker;
  /** The declarations of the unscoped reads, with their names. */
  reads: ReadonlyMap<ts.Declaration, string>;
}

function compile(folder: string): ts.Program {
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => join(folder, path));
  return ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  });
}

function exportsAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol[] {
  const module = checker.getSymbolAtLocation(node);
  return module === undefined ? [] : checker.getExportsOfModule(module);
}

function declarationsOfReads(
  folder: string,
  program: ts.Program,
  checker: ts.TypeChecker,
): Map<ts.Declaration, string> {
  const recordsFile = program.getSourceFile(join(folder, "knowledge", "records.ts"));
  const exported = recordsFile === undefined ? [] : exportsAt(checker, recordsFile);
  const reads = new Map<ts.Declaration, string>();
  for (const name of unscopedReads) {
    const declarations = exported.find((symbol) => symbol.name === name)?.declarations;
    if (declarations === undefined) {
      throw new Error(`knowledge/records.ts exports no ${name}`);
    }
    for (const declaration of declarations) {
      reads.set(declaration, name);
    }
  }
  return reads;
}

function openTree(root: string): SourceTree {
  // The compiler may name a file by its real path.
  const folder = realpathSync(root);
  const program = compile(folder);
  const checker = program.getTypeChecker();
  return {
    folder,
    program,
    checker,
    reads: declarationsOfReads(folder, program, checker),
  };
}

/** The unscoped read a symbol stands for, under whatever name. */
function readOf(
  { checker, reads }: SourceTree,
  symbol: ts.Symbol | undefined,
): string | undefined {
  if (symbol === undefined) {
    return undefined;
  }
  const original =
    (symbol.flags & ts.SymbolFlags.Alias) === 0
      ? symbol
      : checker.getAliasedSymbol(symbol);
  return original.declarations
    ?.map((declaration) => reads.get(declaration))
    .find((name) => name !== undefined);
}

function holdsRead(tree: SourceTree, module: ts.Node): boolean {
  return exportsAt(tree.checker, module).some(
    (symbol) => readOf(tree, symbol) !== undefined,
  );
}

/** The reads that `const { searchRecords: s } = records` takes out. */
function readsTakenApart(
  tree: SourceTree,
  pattern: ts.ObjectBindingPattern,
): (string | undefined)[] {
  const type = tree.checker.getTypeAtLocation(pattern);
  return pattern.elements.map(({ propertyName, name }) => {
    const key = propertyName ?? name;
    return ts.isIdentifier(key) || ts.isStringLiteralLike(key)
      ? readOf(tree, tree.checker.getPropertyOfType(type, key.text))
      : undefined;
  });
}

/** What one node, without those inside it, gets hold of. */
function readsAt(tree: SourceTree, node: ts.Node): (string | undefined)[] {
  if (
    ts.isIdentifier(node) ||
    (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent))
  ) {
    return [readOf(tree, tree.checker.getSymbolAtLocation(node))];
  }
  if (ts.isObjectBindingPattern(node)) {
    return readsTakenApart(tree, node);
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) &&
    holdsRead(tree, node.moduleSpecifier)
  ) {
    return ["export *"];
  }
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments[0] !== undefined &&
    holdsRead(tree, node.arguments[0])
  ) {
    return ["import()"];
  }
  return [];
}

/** What a node and everything inside it gets hold of. */
function readsWithin(tree: SourceTree, node: ts.Node): string[] {
  const found = readsAt(tree, node).filter((read) => read !== undefined);
  ts.forEachChild(node, (child) => {
    found.push(...readsWithin(tree, child));
  });
  return found;
}

function mayRead(path: string): boolean {
  return path === "cli.ts" || path.startsWith(`knowledge${sep}`);
}

/**
 * Finds who imports an unscoped read, by what the compiler resolves each name
 * to: aliases, namespaces and re-exports are followed to the declaration.
 * The knowledge modules and the owner's terminal commands (`cli.ts`) may
 * import them and are left out.
 *
 * Gives `file: read` for each. A whole module that holds such a read and is
 * passed on or loaded at run time is given as `export *` or `import()`.
 */
export function unscopedReadImports(root: string): string[] {
  const tree = openTree(root);
  const found = tree.program.getSourceFiles().flatMap((file) => {
    const path = relative(tree.folder, file.fileName);
    return path.startsWith("..") || mayRead(path)
      ? []
      : readsWithin(tree, file).map((read) => `${path}: ${read}`);
  });
  return [...new Set(found)].sort();
}
