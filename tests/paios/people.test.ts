import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  capabilities,
  createPeople,
  defaultPreset,
  Grant,
  MissingGrantError,
  PermissionChangeError,
  type People,
  type Person,
} from "../../src/paios/people/people.js";

const settings = {
  ownerId: "100",
  trustedPeople: new Map([
    ["wife", "222"],
    ["дружина", "222"],
  ]),
};

function open(root = mkdtempSync(join(tmpdir(), "paios-people-"))): {
  root: string;
  people: People;
} {
  return { root, people: createPeople(root, settings) };
}

function rows(root: string, table: string): Record<string, unknown>[] {
  const database = new DatabaseSync(join(root, "knowledge.sqlite"), {
    readOnly: true,
  });
  try {
    return database.prepare(`SELECT * FROM ${table}`).all();
  } finally {
    database.close();
  }
}

function managing(people: People): Grant<"manage permissions"> {
  const grant = people.authorize(people.identify("100"), "manage permissions");
  assert.ok(grant instanceof Grant);
  return grant;
}

test("a person is known by user id alone", () => {
  const { people } = open();
  assert.deepEqual(people.identify("100"), { id: "100", role: "owner", name: "owner" });
  assert.deepEqual(people.identify("222"), { id: "222", role: "trusted", name: "wife" });
  for (const id of ["333", "owner", "wife", "", "0100"]) {
    assert.equal(people.identify(id).role, "guest", id);
  }
});

test("an alias finds its person in any letter case", () => {
  const { people } = open();
  assert.equal(people.named("Wife")?.id, "222");
  assert.equal(people.named("ДРУЖИНА")?.id, "222");
  assert.equal(people.named("somebody"), undefined);
});

test("nobody is the owner while none is configured", () => {
  const people = createPeople(open().root);
  for (const id of ["100", "", "undefined"]) {
    assert.equal(people.identify(id).role, "guest");
  }
});

test("everyone but the owner starts with the default preset", () => {
  const { people } = open();
  assert.deepEqual(people.capabilitiesOf(people.identify("100")), [...capabilities]);
  for (const id of ["222", "333"]) {
    const person = people.meet(id);
    assert.deepEqual(people.capabilitiesOf(person), ["ask", "web search", "reports"]);
  }
});

test("a person authorizes exactly for the capabilities they hold", () => {
  const { people } = open();
  for (const id of ["100", "222"]) {
    const person = people.meet(id);
    const held = people.capabilitiesOf(person);
    for (const capability of capabilities) {
      const decision = people.authorize(person, capability);
      assert.equal(decision instanceof Grant, held.includes(capability), capability);
      assert.equal(decision.person.id, id);
      assert.equal(decision.capability, capability);
    }
  }
});

test("a person object that claims to be the owner gains nothing", () => {
  const { people } = open();
  const claimed: Person = { id: "333", role: "owner", name: "owner" };
  const decision = people.authorize(claimed, "email");
  assert.ok(!(decision instanceof Grant));
  assert.equal(decision.person.role, "guest");
  assert.deepEqual(people.capabilitiesOf(claimed), [...defaultPreset]);
});

test("a grant cannot be forged or used for something else", () => {
  const { people } = open();
  const wife = people.identify("222");
  const ask = people.authorize(wife, "ask");
  assert.ok(ask instanceof Grant);
  Grant.require(ask, "ask");
  const forged = [
    undefined,
    {},
    { person: people.identify("100"), capability: "email" },
    Object.create(Grant.prototype) as unknown,
    ask,
  ];
  for (const grant of forged) {
    assert.throws(() => Grant.require(grant, "email"), MissingGrantError);
  }
});

test("the owner's change is stored with its author and survives a restart", () => {
  const { root, people } = open();
  const wife = people.meet("222");
  people.change(managing(people), wife, { allow: ["reminders", "calendar"] });
  const expected = ["ask", "web search", "reports", "calendar", "reminders"];
  assert.deepEqual(people.capabilitiesOf(wife), expected);

  const reopened = open(root).people;
  assert.deepEqual(reopened.capabilitiesOf(reopened.meet("222")), expected);
  const changes = rows(root, "permission_changes");
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.person_id, "222");
  assert.equal(changes[0]?.author_id, "100");
  assert.deepEqual(JSON.parse(String(changes[0]?.before)), [...defaultPreset]);
  assert.deepEqual(JSON.parse(String(changes[0]?.after)), expected);
});

test("a person with nothing left does not get the preset again", () => {
  const { root, people } = open();
  const wife = people.meet("222");
  people.change(managing(people), wife, { refuse: [...defaultPreset] });
  const reopened = open(root).people;
  assert.deepEqual(reopened.capabilitiesOf(reopened.meet("222")), []);
});

test("a change that alters nothing is not logged", () => {
  const { root, people } = open();
  people.change(managing(people), people.meet("222"), { allow: ["ask"] });
  assert.deepEqual(rows(root, "permission_changes"), []);
});

test("nobody edits the owner, and nobody else gets to manage permissions", () => {
  const { root, people } = open();
  const grant = managing(people);
  assert.throws(
    () => people.change(grant, people.identify("100"), { refuse: ["ask"] }),
    PermissionChangeError,
  );
  assert.throws(
    () => people.change(grant, people.meet("222"), { allow: ["manage permissions"] }),
    PermissionChangeError,
  );
  const ask = people.authorize(people.identify("222"), "ask");
  assert.throws(
    () =>
      people.change(
        // The types forbid this call; the store must refuse it anyway.
        ask as unknown as Grant<"manage permissions">,
        people.identify("222"),
        { allow: ["email"] },
      ),
    MissingGrantError,
  );
  assert.deepEqual(people.capabilitiesOf(people.identify("222")), [...defaultPreset]);
  assert.deepEqual(rows(root, "permission_changes"), []);
});

test("a stored right to manage permissions is not honoured", () => {
  const { root, people } = open();
  people.meet("222");
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  database.exec(
    `UPDATE person_permissions SET capabilities = '["ask","manage permissions","shell"]'`,
  );
  database.close();
  assert.deepEqual(people.capabilitiesOf(people.identify("222")), ["ask"]);
});
