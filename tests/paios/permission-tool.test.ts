import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  handlePermissions,
  type PermissionRequest,
} from "../../src/paios/actions/permissions.js";
import {
  createPeople,
  Grant,
  MissingGrantError,
  type People,
} from "../../src/paios/people/people.js";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function bench(): {
  people: People;
  say: (words: string, extra?: Partial<PermissionRequest>) => string;
  wifeMay: () => string;
} {
  const root = mkdtempSync(join(tmpdir(), "paios-permission-tool-"));
  roots.push(root);
  const people = createPeople(root, {
    ownerId: "100",
    trustedPeople: new Map([["wife", "200"], ["дружині", "200"], ["son", "300"]]),
  });
  const grant = people.authorize(people.identify("100"), "manage permissions");
  assert.ok(grant instanceof Grant);
  return {
    people,
    say: (words, extra = {}) =>
      handlePermissions(grant, { words, isForwarded: false, ...extra }, people),
    wifeMay: () => people.capabilitiesOf(people.identify("200")).join(", "),
  };
}

const preset = "ask, web search, reports";

test("words that allow something widen the preset", () => {
  for (const words of [
    "allow calendar and reminders for the wife",
    "Please let my wife use the calendar and set reminders.",
    "give Wife access to calendar, reminders",
    "дозволь дружині календар і нагадування",
  ]) {
    const { say, wifeMay } = bench();
    const reply = say(words);
    assert.equal(wifeMay(), `${preset}, calendar, reminders`, words);
    assert.match(reply, /^Changed\. wife may: ask, web search, reports, calendar, reminders\.$/);
  }
});

test("words that refuse something narrow it", () => {
  for (const words of [
    "forbid web search for the wife",
    "revoke access to web search for my wife",
    "take away web search from wife",
    "заборони дружині пошук в інтернеті",
  ]) {
    const { say, wifeMay } = bench();
    assert.match(say(words), /^Changed\./, words);
    assert.equal(wifeMay(), "ask, reports", words);
  }
});

test("a change that is already so says that nothing changed", () => {
  const { say } = bench();
  assert.match(say("allow reports for the wife"), /^Nothing to change\. wife may: ask/);
});

test("words that are not wholly understood change nothing", () => {
  for (const words of [
    "don't allow calendar for the wife",
    "do not allow calendar for the wife",
    "allow calendar for the wife?",
    "allow calendar for the wife until Friday",
    "allow calendar for the wife if she asks",
    "allow everything but email for the wife",
    "allow the wife to remove reminders",
    "allow calendar and remove reports for the wife",
    "allow calendar for the wife and son",
    "allow calendar for the wife and Peter",
    "allow calendar for the wife's sister",
    "allow calendar",
    "allow the wife",
    "allow the wife to manage permissions",
    "не дозволяй дружині календар",
    "дозволь дружині лише календар",
  ]) {
    const { people, say, wifeMay } = bench();
    assert.doesNotMatch(say(words), /^Changed/, words);
    assert.equal(wifeMay(), preset, words);
    assert.equal(people.capabilitiesOf(people.identify("300")).join(", "), preset, words);
  }
});

test("a question gives an example, and one person alone gives their list", () => {
  const { say } = bench();
  assert.match(say("change the permissions"), /allow calendar and reminders for wife/);
  assert.equal(say("what may the wife do?"), "Nothing changed. wife may: ask, web search, reports.");
});

test("the right to manage permissions cannot be given, and the reply says so", () => {
  const { say, wifeMay } = bench();
  assert.match(say("allow the wife to manage permissions"), /only the owner/);
  assert.match(say("allow calendar and manage permissions for the wife"), /only the owner/);
  assert.equal(wifeMay(), preset);
});

test("a forwarded message changes nothing: somebody else wrote it", () => {
  const { say, wifeMay } = bench();
  assert.match(say("allow calendar for the wife", { isForwarded: true }), /forwarded/);
  assert.equal(wifeMay(), preset);
});

test("only a grant to manage permissions opens it", () => {
  const { people, wifeMay } = bench();
  for (const grant of [
    undefined,
    people.authorize(people.identify("200"), "manage permissions"),
    people.authorize(people.identify("100"), "calendar"),
  ]) {
    // Reading somebody's list needs the grant as much as a change does.
    for (const words of ["allow calendar for the wife", "what may the wife do?"]) {
      assert.throws(
        () =>
          handlePermissions(
            grant as Grant<"manage permissions">,
            { words, isForwarded: false },
            people,
          ),
        MissingGrantError,
      );
    }
  }
  assert.equal(wifeMay(), preset);
});

test("a reply or a mention names a person who has no alias", () => {
  const { people, say } = bench();
  const guest = people.identify("999");
  assert.match(say("allow calendar", { repliedToId: "999" }), /^Changed\. guest may: .*calendar/);
  assert.match(say("forbid web search for them", { repliedToId: "999" }), /^Changed\./);
  assert.match(
    say("allow reminders for Ann Lee", { mentions: [{ id: "999", text: "Ann Lee" }] }),
    /^Changed\./,
  );
  assert.deepEqual(people.capabilitiesOf(guest), ["ask", "reports", "calendar", "reminders"]);
  assert.equal(people.identify("999").role, "guest");
  assert.ok(!people.trusted().some(({ id }) => id === "999"));
});

test("a reply never adds a second person to the one who is named", () => {
  const { people, say, wifeMay } = bench();
  const guest = people.identify("999");
  const before = people.capabilitiesOf(guest);
  assert.match(say("allow calendar for wife", { repliedToId: "999" }), /^Changed\. wife/);
  assert.match(say("allow reminders for wife and them", { repliedToId: "999" }), /^Nothing changed/);
  assert.match(say("allow calendar for them"), /^Nothing changed/);
  assert.equal(wifeMay(), `${preset}, calendar`);
  assert.deepEqual(people.capabilitiesOf(guest), before);
});

test("a reply to the owner's own message changes nothing", () => {
  const { say } = bench();
  assert.match(say("forbid email", { repliedToId: "100" }), /owner's permissions are fixed/);
});
