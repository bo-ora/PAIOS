import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

import { collectMachineDiagnostics } from "../../src/paios/assistant-process/checks.js";
import {
  claimInstance,
  isAssistantRunning,
  readState,
} from "../../src/paios/assistant-process/instance.js";
import {
  parseSettings,
  SettingsFileError,
  withSettingsFile,
} from "../../src/paios/assistant-process/settings-loader.js";
import { openKnowledgeDatabase } from "../../src/paios/knowledge/database.js";
import { storeSetting } from "../../src/paios/settings-file.js";

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paios-process-"));
  roots.push(root);
  return root;
}

test("a settings file is read as a shell would load it", () => {
  assert.deepEqual(
    parseSettings(
      [
        "# a comment",
        "",
        "PLAIN=123:abc_DEF-9",
        "export EXPORTED=yes",
        "SINGLE='two words $HOME \"x\"'",
        'DOUBLE="two words \\$5 \\"x\\""',
        "EMPTY=",
        "TRAILING=value   # why it is set",
        "HASH=a#b",
        "  INDENTED=1  ",
        "WINDOWS=line\r",
        "FOLDER=~/data",
        "QUOTED_TILDE='~/data'",
        "REPEATED=first",
        "REPEATED=second",
      ].join("\n"),
      "/home/someone",
    ),
    {
      PLAIN: "123:abc_DEF-9",
      EXPORTED: "yes",
      SINGLE: 'two words $HOME "x"',
      DOUBLE: 'two words $5 "x"',
      EMPTY: "",
      TRAILING: "value",
      HASH: "a#b",
      INDENTED: "1",
      WINDOWS: "line",
      FOLDER: "/home/someone/data",
      QUOTED_TILDE: "~/data",
      REPEATED: "second",
    },
  );
});

test("a line that a shell would read in another way is refused without its value", () => {
  for (const line of [
    "TOKEN=hidden words",
    "TOKEN=$hidden",
    'TOKEN="$hidden"',
    "TOKEN=`hidden`",
    "TOKEN=$(hidden)",
    "TOKEN='hidden",
    "TOKEN='hidden'more",
    "TOKEN=hidden;hidden",
    "TOKEN = hidden",
    "hidden",
  ]) {
    assert.throws(
      () => parseSettings(`GOOD=1\n${line}\n`),
      (error: Error) => {
        assert.ok(error instanceof SettingsFileError, line);
        assert.match(error.message, /line 2/);
        assert.doesNotMatch(error.message, /hidden/);
        return true;
      },
    );
  }
});

test("a stored setting is read back, and the file wins over an older value", () => {
  const path = join(temporaryRoot(), ".local", "secrets.env");
  storeSetting(path, "GOOGLE_REFRESH_TOKEN", "1//new-token_x");
  assert.deepEqual(
    withSettingsFile(path, { GOOGLE_REFRESH_TOKEN: "old", PATH: "/bin" }),
    { GOOGLE_REFRESH_TOKEN: "1//new-token_x", PATH: "/bin" },
  );
  const environment = { PATH: "/bin" };
  assert.deepEqual(withSettingsFile(`${path}.missing`, environment), environment);
});

test("one data folder has one assistant at a time", () => {
  const dataRoot = temporaryRoot();
  assert.equal(isAssistantRunning(dataRoot), false);
  const first = claimInstance(dataRoot);
  assert.ok(first !== undefined);
  assert.equal(isAssistantRunning(dataRoot), true);
  assert.equal(claimInstance(dataRoot), undefined);
  first.report("bot", true);
  assert.equal(readState(dataRoot)?.pid, process.pid);
  assert.equal(readState(dataRoot)?.bot, true);
  assert.equal(readState(dataRoot)?.store, undefined);

  first.release();
  assert.equal(isAssistantRunning(dataRoot), false);
  assert.equal(readState(dataRoot), undefined);
  const second = claimInstance(dataRoot);
  assert.ok(second !== undefined);
  second.release();
});

test("the machine check names a data folder and a tool that will not do", async () => {
  const root = temporaryRoot();
  const check = (
    environment: Record<string, string>,
  ): ReturnType<typeof collectMachineDiagnostics> =>
    collectMachineDiagnostics(root, { PATH: "", ...environment });

  const fresh = await check({});
  assert.deepEqual(fresh.problems, []);
  assert.ok(fresh.summary.includes("Knowledge store: will be created"));
  assert.ok(fresh.summary.includes("Charts: ready"));
  assert.ok(fresh.notices.some((line) => line.startsWith("Voice messages: ")));

  // Looking must not create, change, or upgrade anything.
  const dataRoot = join(root, ".local", "paios", "knowledge");
  assert.throws(() => statSync(dataRoot));

  const connection = openKnowledgeDatabase(dataRoot);
  connection.close();
  assert.ok((await check({})).summary.includes("Knowledge store: found"));

  const database = new DatabaseSync(join(dataRoot, "knowledge.sqlite"));
  database.exec("UPDATE schema_metadata SET version = 999");
  database.close();
  assert.match((await check({})).problems.join("\n"), /newer version of PAIOS/);

  writeFileSync(join(dataRoot, "knowledge.sqlite"), "not a database at all");
  assert.match((await check({})).problems.join("\n"), /cannot be opened/);

  const file = join(root, "a-file");
  writeFileSync(file, "");
  assert.match(
    (await check({ PAIOS_DATA_ROOT: join(file, "data") })).problems.join("\n"),
    /cannot be written/,
  );

  const missing = await check({
    PAIOS_DATA_ROOT: temporaryRoot(),
    PAIOS_MAIN_MODEL: "codex-subscription",
    PAIOS_WEB_SEARCH: "claude-subscription",
  });
  assert.equal(missing.problems.length, 2);
  assert.match(missing.problems.join("\n"), /codex is not on the PATH/);
  assert.match(missing.problems.join("\n"), /claude is not on the PATH/);

  const tools = join(root, "bin");
  mkdirSync(tools);
  writeFileSync(join(tools, "codex"), "", { mode: 0o755 });
  const found = await check({
    PATH: tools,
    PAIOS_DATA_ROOT: temporaryRoot(),
    PAIOS_MAIN_MODEL: "codex-subscription",
  });
  assert.deepEqual(found.problems, []);
});

test("the command of the voice notice checks what the settings file names", async () => {
  const root = temporaryRoot();
  mkdirSync(join(root, ".local"));
  writeFileSync(join(root, ".local", "secrets.env"), "PAIOS_WHISPER_MODEL_PATH='/no such/model.bin'\n");
  writeFileSync(join(root, "paios"), '#!/bin/sh\necho "$*: $PAIOS_WHISPER_MODEL_PATH"\n', { mode: 0o755 });
  const { notices } = await collectMachineDiagnostics(root, { PATH: "" });
  const command = /^Voice messages: .*\(run '(.*)'\)$/.exec(
    notices.find((line) => line.startsWith("Voice messages: ")) ?? "",
  )?.[1];
  assert.ok(command !== undefined);
  const { stdout } = spawnSync("/bin/sh", ["-c", command], { cwd: root, encoding: "utf8", env: {} });
  assert.equal(stdout, "knowledge doctor: /no such/model.bin\n");
});
