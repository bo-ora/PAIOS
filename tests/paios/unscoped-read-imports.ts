import { readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";

import ts from "typescript";

/** The reads of `knowledge/records.ts` that look into every chat at once. */
const unscopedReads = ["searchRecords", "listRecords", "getRecord"];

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
  // The compiler may name a file by its real path.
  const folder = realpathSync(root);
  const files = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => join(folder, path));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  });
  const checker = program.getTypeChecker();

  const exportsAt = (node: ts.Node): ts.Symbol[] => {
    const module = checker.getSymbolAtLocation(node);
    return module === undefined ? [] : checker.getExportsOfModule(module);
  };
  const recordsFile = program.getSourceFile(join(folder, "knowledge", "records.ts"));
  const recordsExports = recordsFile === undefined ? [] : exportsAt(recordsFile);
  const reads = new Map<ts.Declaration, string>();
  for (const name of unscopedReads) {
    const declarations = recordsExports.find((symbol) => symbol.name === name)?.declarations;
    if (declarations === undefined) {
      throw new Error(`knowledge/records.ts exports no ${name}`);
    }
    for (const declaration of declarations) {
      reads.set(declaration, name);
    }
  }

  /** The unscoped read a symbol stands for, under whatever name. */
  const readOf = (symbol: ts.Symbol | undefined): string | undefined => {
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
  };
  const holdsRead = (module: ts.Node): boolean =>
    exportsAt(module).some((symbol) => readOf(symbol) !== undefined);

  const found = new Set<string>();
  for (const file of program.getSourceFiles()) {
    const path = relative(folder, file.fileName);
    if (
      path.startsWith("..") ||
      path === "cli.ts" ||
      path.startsWith(`knowledge${sep}`)
    ) {
      continue;
    }
    const report = (what: string | undefined): void => {
      if (what !== undefined) {
        found.add(`${path}: ${what}`);
      }
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isIdentifier(node) ||
        (ts.isStringLiteralLike(node) && ts.isElementAccessExpression(node.parent))
      ) {
        report(readOf(checker.getSymbolAtLocation(node)));
      } else if (ts.isObjectBindingPattern(node)) {
        const type = checker.getTypeAtLocation(node);
        for (const { propertyName, name } of node.elements) {
          const key = propertyName ?? name;
          if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
            report(readOf(checker.getPropertyOfType(type, key.text)));
          }
        }
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier !== undefined &&
        (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)) &&
        holdsRead(node.moduleSpecifier)
      ) {
        report("export *");
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] !== undefined &&
        holdsRead(node.arguments[0])
      ) {
        report("import()");
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return [...found].sort();
}
