import type { DatabaseSync } from "node:sqlite";

import { openKnowledgeDatabase } from "../knowledge/database.js";

/**
 * Who is speaking and what they may do (ADR-0009 §4). A person is known by
 * Telegram user id alone; a display name or a claim in the text is never read
 * here. The owner comes from the settings and holds every capability;
 * everyone else holds what is stored for them. A tool takes a `Grant`, which
 * only `authorize` makes, so an unchecked call does not compile.
 */

export const capabilities = [
  "ask",
  "web search",
  "calendar",
  "reminders",
  "reports",
  "email",
  "import",
  "manage permissions",
] as const;

export type Capability = (typeof capabilities)[number];

/** What everyone but the owner starts with. */
export const defaultPreset = [
  "ask",
  "web search",
  "reports",
] as const satisfies readonly Capability[];

export interface Person {
  /** The Telegram user id. */
  id: string;
  /** `trusted` people are named in the settings; it gives them no rights. */
  role: "owner" | "trusted" | "guest";
  /** "owner", the person's first alias in the settings, or "guest". */
  name: string;
}

export class MissingGrantError extends Error {
  constructor() {
    super("No permission was granted for this.");
  }
}

export class PermissionChangeError extends Error {}

let issue: <C extends Capability>(person: Person, capability: C) => Grant<C>;

/** Proof that a person may use one capability. Made only by `authorize`. */
export class Grant<C extends Capability = Capability> {
  readonly #made = true;

  private constructor(
    readonly person: Person,
    readonly capability: C,
  ) {
    Object.freeze(this);
  }

  static {
    issue = (person, capability) => new Grant(person, capability);
  }

  /** Refuses anything that `authorize` did not make for this capability. */
  static require<C extends Capability>(
    grant: unknown,
    capability: C,
  ): asserts grant is Grant<C> {
    if (
      typeof grant !== "object" ||
      grant === null ||
      !(#made in grant) ||
      (grant as Grant).capability !== capability
    ) {
      throw new MissingGrantError();
    }
  }
}

export interface Refusal {
  person: Person;
  capability: Capability;
}

export interface PermissionChange {
  allow?: readonly Capability[];
  refuse?: readonly Capability[];
}

export interface People {
  /** The person the settings name as the owner, if they name one. */
  owner(): Person | undefined;
  /** The owner and the people the settings name, each once. */
  trusted(): Person[];
  identify(userId: string): Person;
  /** The person an alias of the settings names, in any letter case. */
  named(alias: string): Person | undefined;
  /** Identifies a person who was heard, and stores the preset for a new one. */
  meet(userId: string): Person;
  /** Everything the person may do, what was allowed later last. */
  capabilitiesOf(person: Person): Capability[];
  /** Looks the person up again by id; nothing else about them is believed. */
  authorize<C extends Capability>(
    person: Person,
    capability: C,
  ): Grant<C> | Refusal;
  /** Stores a change and who made it, both or neither. */
  change(
    grant: Grant<"manage permissions">,
    person: Person,
    change: PermissionChange,
  ): void;
}

export interface PeopleSettings {
  ownerId?: string;
  /** User id by lower-case alias; a person may have several. */
  trustedPeople?: ReadonlyMap<string, string>;
}

function isCapability(value: unknown): value is Capability {
  return (capabilities as readonly unknown[]).includes(value);
}

/** The owner alone manages permissions, whatever a stored list may say. */
function isGrantable(value: unknown): value is Capability {
  return isCapability(value) && value !== "manage permissions";
}

export function createPeople(
  dataRoot: string,
  settings: PeopleSettings = {},
): People {
  const { ownerId, trustedPeople = new Map<string, string>() } = settings;

  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  function identify(userId: string): Person {
    if (ownerId !== undefined && userId === ownerId) {
      return { id: userId, role: "owner", name: "owner" };
    }
    const alias = [...trustedPeople].find(([, id]) => id === userId)?.[0];
    return alias === undefined
      ? { id: userId, role: "guest", name: "guest" }
      : { id: userId, role: "trusted", name: alias };
  }

  function readStored(database: DatabaseSync, userId: string): Capability[] {
    const row = database
      .prepare("SELECT capabilities FROM person_permissions WHERE person_id = ?")
      .get(userId) as { capabilities: string } | undefined;
    if (row === undefined) {
      return [...defaultPreset];
    }
    const stored: unknown = JSON.parse(row.capabilities);
    return Array.isArray(stored) ? stored.filter(isGrantable) : [];
  }

  function insertPreset(database: DatabaseSync, userId: string): void {
    database
      .prepare(`
        INSERT INTO person_permissions (person_id, capabilities, met_at)
        VALUES (?, ?, ?) ON CONFLICT DO NOTHING
      `)
      .run(userId, JSON.stringify(defaultPreset), new Date().toISOString());
  }

  function capabilitiesOf({ id }: Person): Capability[] {
    return identify(id).role === "owner"
      ? [...capabilities]
      : withDatabase((database) => readStored(database, id));
  }

  return {
    owner: () => (ownerId === undefined ? undefined : identify(ownerId)),
    trusted: () =>
      [
        ...new Set([
          ...(ownerId === undefined ? [] : [ownerId]),
          ...trustedPeople.values(),
        ]),
      ].map(identify),
    identify,
    capabilitiesOf,

    named(alias) {
      const id = trustedPeople.get(alias.toLowerCase());
      return id === undefined ? undefined : identify(id);
    },

    meet(userId) {
      const person = identify(userId);
      if (person.role !== "owner") {
        withDatabase((database) => {
          insertPreset(database, userId);
        });
      }
      return person;
    },

    authorize(person, capability) {
      const known = identify(person.id);
      return capabilitiesOf(known).includes(capability)
        ? issue(known, capability)
        : { person: known, capability };
    },

    change(grant, person, { allow = [], refuse = [] }) {
      Grant.require(grant, "manage permissions");
      if (identify(person.id).role === "owner") {
        throw new PermissionChangeError("The owner's permissions are fixed.");
      }
      if (!allow.every(isGrantable)) {
        throw new PermissionChangeError(
          "Only the owner can manage permissions.",
        );
      }
      withDatabase((database) => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const before = readStored(database, person.id);
          const added = capabilities.filter((capability) =>
            allow.includes(capability),
          );
          const after = [...new Set([...before, ...added])].filter(
            (capability) => !refuse.includes(capability),
          );
          if (
            before.length !== after.length ||
            before.some((capability) => !after.includes(capability))
          ) {
            insertPreset(database, person.id);
            database
              .prepare(
                "UPDATE person_permissions SET capabilities = ? WHERE person_id = ?",
              )
              .run(JSON.stringify(after), person.id);
            database
              .prepare(`
                INSERT INTO permission_changes
                  (person_id, author_id, before, after, changed_at)
                VALUES (?, ?, ?, ?, ?)
              `)
              .run(
                person.id,
                grant.person.id,
                JSON.stringify(before),
                JSON.stringify(after),
                new Date().toISOString(),
              );
          }
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      });
    },
  };
}
