import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";

/**
 * Finds what a program reads from its environment, by the types the compiler
 * gives: a value that maps any name to `string | undefined` is an environment,
 * whatever it is called and however many functions it went through.
 */
export interface EnvironmentReads {
  /** The variables that are read by one known name. */
  names: ReadonlySet<string>;
  /** Places, as `file:line`, that name a variable where only one file may. */
  strays: readonly string[];
}

const ownName = /\b(?:PAIOS|TELEGRAM|GOOGLE|OLLAMA)_[A-Z]/;

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .map((path) => join(folder, path));
}

export function environmentReads(
  folder: string,
  /** The one file that may name variables, from the folder. */
  namingFile: string,
): EnvironmentReads {
  const program = ts.createProgram(sourceFiles(folder), {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    skipLibCheck: true,
    noEmit: true,
    types: ["node"],
    typeRoots: [join(process.cwd(), "node_modules", "@types")],
  });
  const checker = program.getTypeChecker();
  const names = new Set<string>();
  const strays: string[] = [];

  function isEnvironment(node: ts.Node): boolean {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(node));
    const value = type.getStringIndexType();
    const has = (flag: ts.TypeFlags): boolean =>
      value?.isUnion() === true &&
      value.types.some((part) => (part.flags & flag) !== 0);
    return (
      // `process.versions` maps names to the same type.
      type.symbol?.name !== "ProcessVersions" &&
      value?.isUnion() === true &&
      value.types.length === 2 &&
      has(ts.TypeFlags.String) &&
      has(ts.TypeFlags.Undefined)
    );
  }

  for (const file of program.getSourceFiles()) {
    const path = relative(folder, file.fileName);
    if (path.startsWith("..") || path === namingFile) {
      continue;
    }
    const stray = (node: ts.Node): void => {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      strays.push(`${path}:${String(line + 1)}`);
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isElementAccessExpression(node) &&
        isEnvironment(node.expression)
      ) {
        const key = checker.getTypeAtLocation(node.argumentExpression);
        if (key.isStringLiteral()) {
          names.add(key.value);
        }
        if (
          !key.isStringLiteral() ||
          ts.isStringLiteralLike(node.argumentExpression)
        ) {
          stray(node);
        }
      } else if (
        ts.isPropertyAccessExpression(node) &&
        isEnvironment(node.expression)
      ) {
        names.add(node.name.text);
        stray(node);
      } else if (ts.isObjectBindingPattern(node) && isEnvironment(node)) {
        stray(node);
      } else if (
        // Goes through all of it, so nobody can tell what it takes.
        (ts.isForInStatement(node) && isEnvironment(node.expression)) ||
        (ts.isCallExpression(node) &&
          /^(Object|Reflect)\.(entries|keys|values|getOwnPropertyNames|ownKeys|get)$/.test(
            node.expression.getText(file),
          ) &&
          node.arguments[0] !== undefined &&
          isEnvironment(node.arguments[0]))
      ) {
        stray(node);
      } else if (
        (ts.isStringLiteralLike(node) ||
          ts.isTemplateHead(node) ||
          ts.isTemplateMiddleOrTemplateTail(node)) &&
        ownName.test(node.text)
      ) {
        stray(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { names, strays };
}
