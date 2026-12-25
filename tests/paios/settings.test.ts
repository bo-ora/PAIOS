import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  onlyInTerminal,
  passedOn,
  secretValues,
} from "../../src/paios/settings.js";
import { environmentReads } from "./environment-reads.js";

test("the check of the reference finds reads that go around the settings", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "paios-reads-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(
    join(folder, "settings.ts"),
    'export const setting = { a: "PAIOS_A", b: "PAIOS_B" } as const;\n',
  );
  writeFileSync(
    join(folder, "reader.ts"),
    [
      'import { setting } from "./settings.js";',
      "type Env = Readonly<Record<string, string | undefined>>;",
      "export const good = (e: Env) => e[setting.a];",
      "export const byName = (e: Env) => e.HIDDEN;",
      'export const byText = (e: Env) => e["QUOTED"];',
      "export const anyOne = (e: Env, name: string) => e[name];",
      "export const either = (e: Env, k: keyof typeof setting) => e[setting[k]];",
      "export const direct = () => process.env.DIRECT;",
      "export const taken = ({ TAKEN }: Env) => TAKEN;",
      "export const all = (e: Env) => Object.entries(e);",
      'export const said = "set PAIOS_A first";',
      "export const other = (e: Record<string, number>) => e.count;",
      "export const maybe = (c: { e?: Env }) => c.e?.MAYBE;",
      "",
    ].join("\n"),
  );
  const { names, strays } = environmentReads(folder, "settings.ts");
  assert.deepEqual(
    [...names].sort(),
    ["DIRECT", "HIDDEN", "MAYBE", "PAIOS_A", "QUOTED"],
  );
  assert.deepEqual(
    strays,
    [4, 5, 6, 7, 8, 9, 10, 11, 13].map((line) => `reader.ts:${String(line)}`),
  );
});

test("the secrets of an environment are its secret values and nothing else", () => {
  assert.deepEqual(
    secretValues({
      TELEGRAM_BOT_TOKEN: " token ",
      GOOGLE_CLIENT_SECRET: "",
      CLAUDE_CODE_OAUTH_TOKEN: "sign-in",
      TELEGRAM_OWNER_ID: "100",
    }),
    ["token", "sign-in"],
  );
});

test("other programs get the listed variables only", () => {
  assert.deepEqual(
    passedOn({
      PATH: "/bin",
      LC_ALL: "C",
      https_proxy: "http://127.0.0.1:1",
      TELEGRAM_BOT_TOKEN: "token",
      ANTHROPIC_API_KEY: "key",
      HOME: undefined,
    }),
    { PATH: "/bin", LC_ALL: "C", https_proxy: "http://127.0.0.1:1" },
  );
});

test("what only the terminal has is found by name", () => {
  const file = { PAIOS_MAIN_MODEL: "local" };
  assert.deepEqual(
    onlyInTerminal(
      {
        PATH: "/bin",
        HOME: "/home/someone",
        LC_ALL: "C",
        PAIOS_MAIN_MODEL: "claude-subscription",
        PAIOS_DATA_ROOT: "/elsewhere",
        PAIOS_WEB_SEARCH: "",
        CODEX_HOME: "/codex",
        NODE_EXTRA_CA_CERTS: "/ca.pem",
        SOMETHING_ELSE: "1",
      },
      file,
    ),
    ["PAIOS_DATA_ROOT", "CODEX_HOME"],
  );
});
