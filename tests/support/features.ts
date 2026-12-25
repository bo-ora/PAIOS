import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { AstBuilder, GherkinClassicTokenMatcher, Parser } from '@cucumber/gherkin';
import { IdGenerator, StepKeywordType, type Step } from '@cucumber/messages';

/** The tag of a scenario whose code does not exist yet. */
export const WIP_TAG = '@wip';

/** One `When` of a scenario with the `Then` lines that follow it. */
export interface StepSpec {
    readonly when: string;
    readonly outcomes: readonly string[];
}

/** A text block (`"""`) under a Given line. */
export interface GivenBlock {
    readonly given: string;
    readonly text: string;
}

export interface ScenarioSpec {
    readonly title: string;
    /** True while the scenario is tagged `@wip`: its test has to fail. */
    readonly wip: boolean;
    readonly given: readonly string[];
    /** The text blocks under Given lines, such as the content of a file. */
    readonly blocks: readonly GivenBlock[];
    readonly steps: readonly StepSpec[];
    /** The `Then` lines, one list per `When`: what a test world must note. */
    outcomes(): string[][];
}

export interface FeatureSpec {
    readonly path: string;
    readonly title: string;
    readonly scenarios: readonly ScenarioSpec[];
}

/** A feature file that breaks the PAIOS feature rules. */
export class FeatureProblems extends Error {
    readonly problems: readonly string[];

    constructor(path: string, problems: readonly string[]) {
        super(`${path}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
        this.name = 'FeatureProblems';
        this.problems = problems;
    }
}

export type ScenarioTest = (spec: ScenarioSpec) => void | Promise<void>;
export type BindScenario = (title: string, test: ScenarioTest) => void;

/**
 * Reads the feature file beside a test and registers one Node test per
 * scenario the callback binds, plus one that fails when a scenario of the
 * feature has no test.
 */
export function bindFeature(testUrl: string, bind: (scenario: BindScenario) => void): void {
    const feature = readFeature(featurePathOf(testUrl));
    const tests = new Map<string, ScenarioTest>();
    const misbound: string[] = [];
    bind((title, test) => {
        if (tests.has(title)) {
            misbound.push(`"${title}" is bound twice`);
        }
        tests.set(title, test);
    });

    void describe(feature.title, () => {
        for (const scenario of feature.scenarios) {
            const test = tests.get(scenario.title);
            if (test) {
                void it(scenario.title, () => runScenario(scenario, test));
            }
        }
        void it('binds every scenario of the feature', () => {
            const problems = [...misbound, ...bindingProblems(feature, [...tests.keys()])];
            assert.deepEqual(problems, []);
        });
    });
}

/** Titles bound to no scenario, and scenarios no test binds. */
export function bindingProblems(feature: FeatureSpec, boundTitles: readonly string[]): string[] {
    const known = new Set(feature.scenarios.map((scenario) => scenario.title));
    const bound = new Set(boundTitles);
    return [
        ...boundTitles
            .filter((title) => !known.has(title))
            .map((title) => `"${title}" is bound but ${feature.path} has no such scenario`),
        ...feature.scenarios
            .filter((scenario) => !bound.has(scenario.title))
            .map((scenario) => `scenario "${scenario.title}" has no test`),
    ];
}

/**
 * Runs a scenario's test. A `@wip` scenario passes only while its test
 * fails, so the tag cannot outlive the work it stands for.
 */
export async function runScenario(scenario: ScenarioSpec, test: ScenarioTest): Promise<void> {
    let compared = false;
    const watched: ScenarioSpec = {
        ...scenario,
        outcomes: () => {
            compared = true;
            return scenario.outcomes();
        },
    };
    const neverCompared = `the test of "${scenario.title}" never read spec.outcomes(): it compares nothing`;
    if (!scenario.wip) {
        await test(watched);
        assert.ok(compared, neverCompared);
        return;
    }
    try {
        await test(watched);
    } catch (error) {
        // Only a failed assertion says "not built". Anything else is a broken
        // test, and hiding it would hide that the scenario may already work.
        if (error instanceof assert.AssertionError) {
            return;
        }
        throw error;
    }
    assert.ok(compared, neverCompared);
    assert.fail(`"${scenario.title}" passes: remove its ${WIP_TAG} tag`);
}

/** The feature file of a test: same folder, same name, read from the sources. */
export function featurePathOf(testUrl: string): string {
    return fileURLToPath(testUrl)
        .replace(/[\\/]\.test-dist(?=[\\/])/u, '')
        .replace(/\.test\.(?:ts|js)$/u, '.feature');
}

export function readFeature(path: string): FeatureSpec {
    return parseFeature(readFileSync(path, 'utf8'), path);
}

export function parseFeature(text: string, path = '<text>'): FeatureSpec {
    const parser = new Parser(new AstBuilder(IdGenerator.incrementing()), new GherkinClassicTokenMatcher());
    let document;
    try {
        document = parser.parse(text);
    } catch (error) {
        throw new FeatureProblems(path, [error instanceof Error ? error.message : String(error)]);
    }
    const feature = document.feature;
    if (!feature || feature.name.trim() === '') {
        throw new FeatureProblems(path, ['the file needs one named Feature']);
    }

    const problems: string[] = [];
    for (const tag of feature.tags) {
        problems.push(`tag ${tag.name} on the Feature line: tag scenarios, one by one`);
    }
    problems.push(...strayKeywords(feature.description, 'the feature description'));
    const scenarios: ScenarioSpec[] = [];
    const titles = new Set<string>();
    for (const child of feature.children) {
        const scenario = child.scenario;
        if (!scenario) {
            problems.push('Background and Rule are not used: every scenario states its own Given');
            continue;
        }
        const title = scenario.name.trim();
        const at = `scenario "${title}"`;
        if (title === '') {
            problems.push(`line ${String(scenario.location.line)}: a scenario needs a title`);
        }
        if (titles.has(title)) {
            problems.push(`${at} appears twice`);
        }
        titles.add(title);
        problems.push(...strayKeywords(scenario.description, `${at}: its description`));
        if (scenario.examples.length > 0 || scenario.keyword.trim() !== 'Scenario') {
            problems.push(`${at}: Scenario Outline is not used, write each case as a scenario`);
        }
        for (const tag of scenario.tags) {
            if (tag.name !== WIP_TAG) {
                problems.push(`${at}: unknown tag ${tag.name}, only ${WIP_TAG} is used`);
            }
        }
        const { given, blocks, steps, stepProblems } = groupSteps(scenario.steps);
        problems.push(...stepProblems.map((problem) => `${at}: ${problem}`));
        scenarios.push({
            title,
            wip: scenario.tags.some((tag) => tag.name === WIP_TAG),
            given,
            blocks,
            steps,
            outcomes: () => steps.map((step) => [...step.outcomes]),
        });
    }
    if (scenarios.length === 0) {
        problems.push('the feature has no scenario');
    }
    if (problems.length > 0) {
        throw new FeatureProblems(path, problems);
    }
    return { path, title: feature.name.trim(), scenarios };
}

const LOOKS_LIKE_GHERKIN = /^\s*(?:@\S|[A-Za-z]+(?: [A-Za-z]+)?:)/u;

/**
 * Gherkin reads any line it does not recognise before the first step as
 * description, so a misspelled `Scenario:` would vanish without a word.
 */
function strayKeywords(description: string, where: string): string[] {
    return description
        .split('\n')
        .filter((line) => LOOKS_LIKE_GHERKIN.test(line))
        .map((line) => `${where} holds "${line.trim()}", which reads like a misplaced keyword`);
}

type Phase = 'start' | 'given' | 'when' | 'then';

/** Given lines first, then pairs of one When and the Then lines after it. */
function groupSteps(all: readonly Step[]): {
    given: string[];
    blocks: GivenBlock[];
    steps: StepSpec[];
    stepProblems: string[];
} {
    const given: string[] = [];
    const blocks: GivenBlock[] = [];
    const steps: { when: string; outcomes: string[] }[] = [];
    const stepProblems: string[] = [];
    let phase: Phase = 'start';
    for (const step of all) {
        const text = step.text.trim();
        const next = phaseOf(step, phase);
        if (text === '') {
            stepProblems.push(`line ${String(step.location.line)}: a step needs text`);
        }
        if (step.dataTable) {
            stepProblems.push(`"${text}": data tables are not used`);
        }
        if (step.docString && next !== 'given') {
            stepProblems.push(`"${text}": only a Given line carries a text block`);
        }
        if (next === 'given') {
            if (phase === 'when' || phase === 'then') {
                stepProblems.push(`"${text}": Given lines come before the first When`);
            }
            given.push(text);
            if (step.docString) {
                blocks.push({ given: text, text: step.docString.content });
            }
        } else if (next === 'when') {
            if (phase === 'when') {
                stepProblems.push(`"${text}": a When is one line, followed by its Then lines`);
            }
            steps.push({ when: text, outcomes: [] });
        } else {
            const open = steps.at(-1);
            if (!open) {
                stepProblems.push(`"${text}": a Then line needs a When before it`);
            } else {
                open.outcomes.push(text);
            }
        }
        phase = next;
    }
    if (steps.length === 0) {
        stepProblems.push('needs at least one When');
    }
    for (const step of steps) {
        if (step.outcomes.length === 0) {
            stepProblems.push(`When "${step.when}" has no Then line`);
        }
    }
    return { given, blocks, steps, stepProblems };
}

function phaseOf(step: Step, previous: Phase): Phase {
    switch (step.keywordType) {
        case StepKeywordType.CONTEXT:
            return 'given';
        case StepKeywordType.ACTION:
            return 'when';
        case StepKeywordType.OUTCOME:
            return 'then';
        default:
            // And, But and * continue the block they follow.
            return previous === 'start' ? 'given' : previous;
    }
}
