# Feature tests

Business requirements as Gherkin feature files, bound to Node tests. A test
passes only while the code produces the same outcome lines its scenario
lists.

The files are standard Gherkin, read with the official `@cucumber/gherkin`
parser. The tests run in Node's own test runner; there is no second runner
and there are no shared step definitions. One scenario is bound to one test.

## Writing a feature

A feature is `<name>.feature` beside `<name>.test.ts`. Tests are compiled
into `.test-dist/`; the feature is read from the source folder.

```gherkin
Feature: Reminders
  Reminders arrive in the chat where they were set.

  Scenario: Sets a reminder and delivers it in the same chat
    A reminder that never arrives is worse than none.

    Given the time is 2026-12-24 16:00
    When the owner asks in the family chat "remind us at 18:00 to book the hotel"
    # the reminder is scheduled
    Then a reminder "book the hotel" is scheduled for 18:00 in the family chat
    And the bot confirms the reminder
    When the time reaches 18:00
    # the reminder arrives where it was set
    Then the bot sends "book the hotel" to the family chat
```

- Each `Scenario:` is one test. The prose under its title says why it
  matters.
- `Given` lines come first and say what is already true. A Given line may
  carry a text block (`"""`), for example the content of a file.
- Then pairs of one `When` line and the `Then` / `And` lines that follow it.
  Those lines are what the test compares, one line per observable outcome.
  A comment above them may sum them up.
- `@wip` on the line above `Scenario:` marks a scenario whose code does not
  exist. Its test must fail; once it passes, the run fails until the tag is
  removed.
- Not used, and refused: `Background`, `Rule`, `Scenario Outline`,
  `Example:` in place of `Scenario:`, data tables, any tag other than
  `@wip`, any tag on the `Feature:` line, a step without text, and a `When`
  with no `Then` line.
- A description line that reads like a heading or a tag (`Scenaro: ...`,
  `@slow`) is refused: Gherkin would otherwise swallow a misspelled
  scenario as prose.

A scenario's title and its `Then` lines are the approved requirement. Change
the code to meet them, never the other way round.

## Binding a feature to its test

```ts
import { strict as assert } from 'node:assert';

import { bindFeature } from '../support/features.js';

bindFeature(import.meta.url, (scenario) => {
    scenario('Sets a reminder and delivers it in the same chat', async (spec) => {
        const world = new AssistantWorld(); // your test world, driving real code
        await world.asksForReminder();
        await world.timeReaches('18:00');

        assert.deepEqual(world.steps.byStep(), spec.outcomes());
    });
});
```

The test world owns a `StepLog`. It runs each `When` inside
`steps.during(() => { ... })` and calls `steps.note(line)` for each thing it
observed the code do. `spec.outcomes()` is the feature's `Then` lines, one
list per `When`.

The run fails for a feature that breaks the rules above, a bound title the
feature does not hold, a title bound twice, a scenario without a test, and
a test that never reads `spec.outcomes()`. A `@wip` scenario counts as not
built only while its test fails an assertion; any other error fails the run.

## Commands

```bash
npm test
```

```bash
npm run lint:features
```

The lint reads every feature under `tests/` without running a test. It
reports rule breaks, a feature whose test does not call `bindFeature`, and a
feature in a folder the `test` script does not run. With `-- --counts` it
prints one line, `features=11 scenarios=77 wip=0`, which the build loop
reads.
