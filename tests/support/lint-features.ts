import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FeatureProblems, readFeature, type FeatureSpec } from './features.js';

const SKIPPED = new Set(['node_modules', 'dist', '.test-dist', '.git', '.local']);

/** Every `.feature` file under the given folders, in a stable order. */
export function featureFilesUnder(roots: readonly string[]): string[] {
    const found: string[] = [];
    const visit = (folder: string): void => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            const path = join(folder, entry.name);
            if (entry.isDirectory()) {
                if (!SKIPPED.has(entry.name)) {
                    visit(path);
                }
            } else if (entry.name.endsWith('.feature')) {
                found.push(path);
            }
        }
    };
    for (const root of roots) {
        visit(root);
    }
    return [...new Set(found)].sort();
}

export interface FeatureLint {
    readonly problems: readonly string[];
    readonly features: number;
    readonly scenarios: number;
    /** Scenarios still tagged `@wip`. */
    readonly wip: number;
}

/**
 * What stops feature files from being trusted before any test runs: no
 * feature at all, a file that breaks the feature rules, one whose test does
 * not bind it, and one in a folder the test run never visits.
 *
 * `testedFolders` are the folders whose tests `npm test` runs; leave it out
 * to skip that check.
 */
export function lintFeatures(
    roots: readonly string[],
    testedFolders?: readonly string[],
): FeatureLint {
    const problems: string[] = [];
    const parsed: FeatureSpec[] = [];
    const files = featureFilesUnder(roots);
    if (files.length === 0) {
        problems.push(`no feature file under ${roots.join(', ')}`);
    }
    const tested = testedFolders?.map((folder) => resolve(folder));
    for (const path of files) {
        try {
            parsed.push(readFeature(path));
        } catch (error) {
            if (!(error instanceof FeatureProblems)) {
                throw error;
            }
            problems.push(...error.problems.map((problem) => `${path}: ${problem}`));
        }
        const test = path.replace(/\.feature$/u, '.test.ts');
        if (!existsSync(test)) {
            problems.push(`${path}: no test beside it (${relative(process.cwd(), test)})`);
        } else if (!/\bbindFeature\(\s*import\.meta\.url\b/u.test(readFileSync(test, 'utf8'))) {
            problems.push(`${path}: the test beside it never calls bindFeature(import.meta.url, ...)`);
        }
        if (tested && !tested.includes(resolve(dirname(path)))) {
            problems.push(`${path}: its folder is not one the test script runs`);
        }
    }
    const scenarios = parsed.flatMap((feature) => feature.scenarios);
    return {
        problems,
        features: files.length,
        scenarios: scenarios.length,
        wip: scenarios.filter((scenario) => scenario.wip).length,
    };
}

/** The folders of the compiled tests the `test` script of a package.json runs. */
export function testedFoldersOf(packageJsonPath: string): string[] {
    const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
        scripts?: Record<string, string>;
    };
    const script = manifest.scripts?.test ?? '';
    const base = dirname(packageJsonPath);
    return [...script.matchAll(/\.test-dist\/(\S+)\/\*\.test\.js/gu)].map((match) =>
        join(base, match[1] ?? ''),
    );
}

/**
 * `lint-features [--counts] [folder...]`. Prints problems and exits 1, or
 * prints a summary. With `--counts` the summary is one machine-readable
 * line: `features=11 scenarios=77 wip=0`.
 */
export function main(args: readonly string[]): number {
    const counts = args.includes('--counts');
    const named = args.filter((arg) => arg !== '--counts');
    const roots = named.length > 0 ? named : ['tests'];
    const manifest = resolve('package.json');
    const lint = lintFeatures(roots, existsSync(manifest) ? testedFoldersOf(manifest) : undefined);
    if (lint.problems.length > 0) {
        for (const problem of lint.problems) {
            console.error(problem);
        }
        return 1;
    }
    const { features, scenarios, wip } = lint;
    console.log(
        counts
            ? `features=${String(features)} scenarios=${String(scenarios)} wip=${String(wip)}`
            : `${String(features)} feature files, ${String(scenarios)} scenarios, ${String(wip)} tagged @wip, no problems`,
    );
    return 0;
}

function runAsScript(): boolean {
    const script = process.argv[1];
    if (script === undefined || !existsSync(script)) {
        return false;
    }
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
}

if (runAsScript()) {
    process.exitCode = main(process.argv.slice(2));
}
