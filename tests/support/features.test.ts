import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    bindingProblems,
    featurePathOf,
    FeatureProblems,
    parseFeature,
    runScenario,
    type ScenarioSpec,
} from './features.js';
import { lintFeatures, testedFoldersOf } from './lint-features.js';
import { StepLog } from './step-log.js';

const feature = `Feature: Reminders
  Reminders arrive where they were set.

  Scenario: Sets and delivers a reminder
    A reminder that never arrives is worse than none.

    Given the time is 16:00
    And the file notes.json holds
      """json
      { "hotel": true }
      """
    When the owner asks for a reminder at 18:00
    # the reminder is scheduled
    Then a reminder is scheduled for 18:00
    And the bot confirms the reminder
    When the time reaches 18:00
    Then the bot sends "book the hotel"

  @wip
  Scenario: Repeats a reminder every week
    When the owner asks for a weekly reminder
    Then a reminder is scheduled for every Monday
`;

function problemsOf(text: string): readonly string[] {
    try {
        parseFeature(text, 'broken.feature');
    } catch (error) {
        assert.ok(error instanceof FeatureProblems);
        return error.problems;
    }
    return [];
}

const compiled = dirname(fileURLToPath(import.meta.url));

/** Runs a throwaway folder of files in a temporary place, then removes it. */
function inFolder<T>(files: Record<string, string>, use: (root: string) => T): T {
    const root = mkdtempSync(join(tmpdir(), 'paios-features-'));
    try {
        for (const [name, text] of Object.entries(files)) {
            mkdirSync(dirname(join(root, name)), { recursive: true });
            writeFileSync(join(root, name), text);
        }
        return use(root);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

/** The environment of a child run: not a part of the test run that starts it. */
function ownRun(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    return env;
}

/** Runs a test file that binds `feature` in a Node test run of its own. */
function runBound(featureText: string, bindings: string): { status: number | null; output: string } {
    const binder = pathToFileURL(join(compiled, 'features.js')).href;
    return inFolder(
        {
            'sample.feature': featureText,
            'sample.test.js': `import assert from 'node:assert/strict';
import { bindFeature } from '${binder}';
bindFeature(import.meta.url, (scenario) => {
${bindings}
});
`,
        },
        (root) => {
            const run = spawnSync(process.execPath, ['--test', join(root, 'sample.test.js')], {
                encoding: 'utf8',
                env: ownRun(),
            });
            return { status: run.status, output: run.stdout + run.stderr };
        },
    );
}

function lintCli(cwd: string, ...args: string[]): { status: number | null; output: string } {
    const run = spawnSync(process.execPath, [...args], { cwd, encoding: 'utf8', env: ownRun() });
    return { status: run.status, output: run.stdout + run.stderr };
}

const twoScenarios = `Feature: Sample
  Scenario: First
    When a
    Then b
  Scenario: Second
    When c
    Then d
`;

function scenario(title: string): ScenarioSpec {
    const found = parseFeature(feature).scenarios.find((each) => each.title === title);
    assert.ok(found);
    return found;
}

void describe('feature files', () => {
    void it('gives the Then lines of each When as one list', () => {
        const spec = scenario('Sets and delivers a reminder');
        assert.deepEqual(spec.outcomes(), [
            ['a reminder is scheduled for 18:00', 'the bot confirms the reminder'],
            ['the bot sends "book the hotel"'],
        ]);
        assert.deepEqual(
            spec.steps.map((step) => step.when),
            ['the owner asks for a reminder at 18:00', 'the time reaches 18:00'],
        );
    });

    void it('keeps the Given lines and their text blocks', () => {
        const spec = scenario('Sets and delivers a reminder');
        assert.deepEqual(spec.given, ['the time is 16:00', 'the file notes.json holds']);
        assert.deepEqual(spec.blocks, [
            { given: 'the file notes.json holds', text: '{ "hotel": true }' },
        ]);
    });

    void it('marks only tagged scenarios as not built', () => {
        assert.equal(scenario('Sets and delivers a reminder').wip, false);
        assert.equal(scenario('Repeats a reminder every week').wip, true);
    });

    void it('hands out outcome lists a test cannot alter', () => {
        const spec = scenario('Sets and delivers a reminder');
        spec.outcomes()[0]?.push('changed');
        assert.equal(spec.outcomes()[0]?.length, 2);
    });

    void it('refuses a When without a Then line', () => {
        const problems = problemsOf('Feature: F\n  Scenario: S\n    When it happens\n');
        assert.deepEqual(problems, ['scenario "S": When "it happens" has no Then line']);
    });

    void it('refuses a Then before any When', () => {
        const problems = problemsOf('Feature: F\n  Scenario: S\n    Then it is so\n');
        assert.ok(problems.includes('scenario "S": "it is so": a Then line needs a When before it'));
    });

    void it('refuses a Given after a When', () => {
        const problems = problemsOf(
            'Feature: F\n  Scenario: S\n    When a\n    Then b\n    Given c\n    When d\n    Then e\n',
        );
        assert.deepEqual(problems, ['scenario "S": "c": Given lines come before the first When']);
    });

    void it('refuses two scenarios with one title', () => {
        const one = '  Scenario: S\n    When a\n    Then b\n';
        assert.deepEqual(problemsOf(`Feature: F\n${one}${one}`), ['scenario "S" appears twice']);
    });

    void it('refuses tags other than @wip, outlines, tables and backgrounds', () => {
        const problems = problemsOf(
            [
                'Feature: F',
                '  Background:',
                '    Given a',
                '  @slow',
                '  Scenario Outline: S',
                '    When <x>',
                '    Then b',
                '      | cell |',
                '    Examples:',
                '      | x |',
                '      | 1 |',
            ].join('\n'),
        );
        assert.deepEqual(problems, [
            'Background and Rule are not used: every scenario states its own Given',
            'scenario "S": Scenario Outline is not used, write each case as a scenario',
            'scenario "S": unknown tag @slow, only @wip is used',
            'scenario "S": "b": data tables are not used',
        ]);
    });

    void it('refuses a tag on the Feature line, an outline without examples and a step without text', () => {
        assert.deepEqual(problemsOf('@wip\nFeature: F\n  Scenario: S\n    When a\n    Then b\n'), [
            'tag @wip on the Feature line: tag scenarios, one by one',
        ]);
        assert.deepEqual(problemsOf('Feature: F\n  Scenario Outline: S\n    When <x>\n    Then b\n'), [
            'scenario "S": Scenario Outline is not used, write each case as a scenario',
        ]);
        assert.deepEqual(problemsOf('Feature: F\n  Example: S\n    When a\n    Then b\n').length, 1);
        assert.deepEqual(problemsOf('Feature: F\n  Scenario: S\n    When \n    Then b\n'), [
            'scenario "S": line 3: a step needs text',
        ]);
    });

    void it('refuses a misspelled keyword that Gherkin would read as description', () => {
        assert.deepEqual(
            problemsOf(
                'Feature: F\n  Scenaro: lost\n    When a\n    Then b\n  Scenario: S\n    When a\n    Then b\n',
            ),
            [
                'the feature description holds "Scenaro: lost", which reads like a misplaced keyword',
            ],
        );
        assert.deepEqual(
            problemsOf('Feature: F\n  Scenario: S\n    Exampels: lost\n    When a\n    Then b\n'),
            ['scenario "S": its description holds "Exampels: lost", which reads like a misplaced keyword'],
        );
    });

    void it('accepts prose that merely starts with a step word', () => {
        const parsed = parseFeature(
            'Feature: F\n  When pinged, the bot helps.\n  Scenario: S\n    Given a quiet chat, nothing is sent.\n    When a\n    Then b\n',
        );
        assert.equal(parsed.scenarios.length, 1);
    });

    void it('refuses text that is not Gherkin', () => {
        assert.equal(problemsOf('Scenario: alone\n').length, 1);
        assert.deepEqual(problemsOf(''), ['the file needs one named Feature']);
    });
});

void describe('binding scenarios to tests', () => {
    void it('names scenarios without a test and tests without a scenario', () => {
        const parsed = parseFeature(feature, 'reminders.feature');
        assert.deepEqual(bindingProblems(parsed, ['Sets and delivers a reminder', 'Snoozes']), [
            '"Snoozes" is bound but reminders.feature has no such scenario',
            'scenario "Repeats a reminder every week" has no test',
        ]);
        assert.deepEqual(
            bindingProblems(parsed, parsed.scenarios.map((each) => each.title)),
            [],
        );
    });

    void it('passes a built scenario whose test passes and fails one whose test fails', async () => {
        const built = scenario('Sets and delivers a reminder');
        await runScenario(built, (spec) => {
            spec.outcomes();
        });
        await assert.rejects(
            runScenario(built, () => {
                throw new Error('wrong outcome');
            }),
            /wrong outcome/u,
        );
    });

    void it('passes a @wip scenario only while its test fails', async () => {
        const wip = scenario('Repeats a reminder every week');
        await runScenario(wip, () => {
            assert.fail('not built yet');
        });
        await assert.rejects(
            runScenario(wip, (spec) => {
                spec.outcomes();
            }),
            /"Repeats a reminder every week" passes: remove its @wip tag/u,
        );
    });

    void it('fails a test that never reads the outcomes', async () => {
        await assert.rejects(
            runScenario(scenario('Sets and delivers a reminder'), () => undefined),
            /never read spec\.outcomes\(\): it compares nothing/u,
        );
    });

    void it('fails a @wip test that passes without reading the outcomes', async () => {
        await assert.rejects(
            runScenario(scenario('Repeats a reminder every week'), () => undefined),
            /never read spec\.outcomes\(\): it compares nothing/u,
        );
    });

    void it('does not take a broken @wip test for one that is not built', async () => {
        await assert.rejects(
            runScenario(scenario('Repeats a reminder every week'), () => {
                throw new TypeError('world is not defined');
            }),
            /world is not defined/u,
        );
    });

    void it('runs green when every scenario is bound and compares', () => {
        const run = runBound(
            twoScenarios,
            `scenario('First', (spec) => { assert.deepEqual([['b']], spec.outcomes()); });
             scenario('Second', (spec) => { assert.deepEqual([['d']], spec.outcomes()); });`,
        );
        assert.equal(run.status, 0, run.output);
    });

    void it('fails the run for an unbound scenario, a title bound twice, an unknown title and a wrong outcome', () => {
        const first = `scenario('First', (spec) => { assert.deepEqual([['b']], spec.outcomes()); });`;
        const second = `scenario('Second', (spec) => { assert.deepEqual([['d']], spec.outcomes()); });`;

        const unbound = runBound(twoScenarios, first);
        assert.equal(unbound.status, 1);
        assert.match(unbound.output, /scenario "Second" has no test/u);

        const twice = runBound(twoScenarios, first + first + second);
        assert.equal(twice.status, 1);
        assert.match(twice.output, /"First" is bound twice/u);

        const unknown = runBound(twoScenarios, `${first}${second}scenario('Third', () => {});`);
        assert.equal(unknown.status, 1);
        assert.match(unknown.output, /"Third" is bound but .* has no such scenario/u);

        const wrong = runBound(
            twoScenarios,
            `${first}scenario('Second', (spec) => { assert.deepEqual([['x']], spec.outcomes()); });`,
        );
        assert.equal(wrong.status, 1);

        const nothing = runBound(twoScenarios, '');
        assert.equal(nothing.status, 1);
        assert.match(nothing.output, /scenario "First" has no test/u);
    });

    void it('finds the feature beside a compiled test', () => {
        assert.equal(
            featurePathOf('file:///repo/.test-dist/tests/assistant/reminders.test.js'),
            '/repo/tests/assistant/reminders.feature',
        );
        assert.equal(
            featurePathOf('file:///repo/tests/assistant/reminders.test.ts'),
            '/repo/tests/assistant/reminders.feature',
        );
    });
});

void describe('feature lint', () => {
    const bound = "bindFeature(import.meta.url, (scenario) => { scenario('x', () => {}); });";

    void it('counts features, scenarios and @wip scenarios', () => {
        inFolder({ 'area/good.feature': feature, 'area/good.test.ts': bound }, (root) => {
            assert.deepEqual(lintFeatures([root], [join(root, 'area')]), {
                problems: [],
                features: 1,
                scenarios: 2,
                wip: 1,
            });
        });
    });

    void it('reports broken features, features nothing binds and folders the test run skips', () => {
        inFolder(
            {
                'area/good.feature': feature,
                'area/good.test.ts': bound,
                'area/lonely.feature': feature,
                'area/empty.feature': feature,
                'area/empty.test.ts': '// binds nothing',
                'area/broken.feature': 'Feature: F\n  Scenario: S\n    When a\n',
                'area/broken.test.ts': bound,
                'area/deep/hidden.feature': feature,
                'area/deep/hidden.test.ts': bound,
                'node_modules/skipped.feature': 'not gherkin',
            },
            (root) => {
                const lint = lintFeatures([root], [join(root, 'area')]);
                const problems = lint.problems.map((problem) => problem.replaceAll(root, ''));
                assert.deepEqual(problems.slice(0, 3), [
                    '/area/broken.feature: scenario "S": When "a" has no Then line',
                    '/area/deep/hidden.feature: its folder is not one the test script runs',
                    '/area/empty.feature: the test beside it never calls bindFeature(import.meta.url, ...)',
                ]);
                assert.match(problems[3] ?? '', /^\/area\/lonely\.feature: no test beside it/u);
                assert.equal(problems.length, 4);
            },
        );
    });

    void it('reports a place with no feature at all', () => {
        inFolder({ 'readme.txt': '' }, (root) => {
            assert.deepEqual(lintFeatures([root]).problems, [`no feature file under ${root}`]);
        });
    });

    void it('reads the tested folders from the test script', () => {
        inFolder(
            {
                'package.json': JSON.stringify({
                    scripts: { test: 'node --test .test-dist/tests/a/*.test.js .test-dist/tests/b/*.test.js' },
                }),
            },
            (root) => {
                assert.deepEqual(testedFoldersOf(join(root, 'package.json')), [
                    join(root, 'tests/a'),
                    join(root, 'tests/b'),
                ]);
            },
        );
    });

    void it('exits 1 on a problem and 0 with counts, also when started through a link', () => {
        const script = join(compiled, 'lint-features.js');
        inFolder(
            {
                'good/a.feature': feature,
                'good/a.test.ts': bound,
                'bad/a.feature': 'Feature: F\n  Scenario: S\n    When a\n',
                'bad/a.test.ts': bound,
            },
            (root) => {
                const good = lintCli(root, script, '--counts', 'good');
                assert.equal(good.status, 0, good.output);
                assert.equal(good.output.trim(), 'features=1 scenarios=2 wip=1');

                const bad = lintCli(root, script, 'bad');
                assert.equal(bad.status, 1);
                assert.match(bad.output, /When "a" has no Then line/u);

                symlinkSync(script, join(root, 'linked.js'));
                assert.equal(lintCli(root, join(root, 'linked.js'), 'bad').status, 1);
            },
        );
    });
});

void describe('step log', () => {
    void it('groups noted lines by step, for moves that wait and moves that do not', async () => {
        const log = new StepLog();
        log.during(() => {
            log.note('first', 'second');
        });
        await log.during(async () => {
            await Promise.resolve();
            log.note('third');
        });
        log.during(() => undefined);
        assert.deepEqual(log.byStep(), [['first', 'second'], ['third'], []]);
    });

    void it('closes a step whose move fails', async () => {
        const log = new StepLog();
        assert.throws(() => {
            log.during(() => {
                log.note('before the failure');
                throw new Error('failed');
            });
        }, /failed/u);
        await assert.rejects(
            log.during(async () => {
                await Promise.resolve();
                throw new Error('failed later');
            }),
            /failed later/u,
        );
        assert.deepEqual(log.byStep(), [['before the failure'], []]);
    });

    void it('refuses a line noted outside a step and a step inside a step', () => {
        const log = new StepLog();
        assert.throws(() => {
            log.note('stray');
        }, /"stray" is noted outside a step/u);
        assert.throws(() => {
            log.during(() => {
                log.during(() => undefined);
            });
        }, /steps do not nest/u);
    });
});
