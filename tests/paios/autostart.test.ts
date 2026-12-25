import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  autostartDefinition,
  type LoginCommand,
} from "../../src/paios/assistant-process/autostart.js";
import {
  parseUnit,
  readLaunchAgent,
  type ServiceDefinition,
} from "./login.js";

/** Characters that mean something to one of the two formats. */
const odd = `/a b/<&>"'\\x/100%h/$HOME/\${USER}/ї`;

const command: LoginCommand = {
  program: [`${odd}/node`, `${odd}/cli.js`, "assistant", "serve"],
  folder: odd,
  environment: { PATH: `${odd}:/usr/bin` },
  log: `${odd}/assistant.log`,
};

const expected: ServiceDefinition = {
  program: command.program,
  folder: command.folder,
  environment: command.environment,
  output: command.log,
  errors: command.log,
  umask: 0o077,
  startsAtLogin: true,
  restartsOnlyAfterFailure: true,
};

test("the systemd unit runs the command as it is, whatever is in its paths", () => {
  const definition = autostartDefinition("linux", "/home/someone", command);
  assert.equal(
    definition?.path,
    "/home/someone/.config/systemd/user/paios-assistant.service",
  );
  assert.equal(
    definition.link,
    "/home/someone/.config/systemd/user/default.target.wants/paios-assistant.service",
  );
  assert.deepEqual(parseUnit(definition.text), expected);
  // A wrong setting stays wrong, however often it is tried.
  assert.match(definition.text, /^RestartPreventExitStatus=2$/m);
});

test(
  "the launchd agent runs the command as it is, whatever is in its paths",
  { skip: process.platform === "darwin" ? false : "plutil is a macOS tool" },
  (t) => {
    const folder = mkdtempSync(join(tmpdir(), "paios-agent-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const definition = autostartDefinition("darwin", "/Users/someone", command);
    assert.equal(
      definition?.path,
      "/Users/someone/Library/LaunchAgents/local.paios.assistant.plist",
    );
    assert.equal(definition.link, undefined);
    const path = join(folder, "agent.plist");
    writeFileSync(path, definition.text);
    assert.deepEqual(readLaunchAgent(path), expected);
  },
);

test("other systems have no definition", () => {
  assert.equal(autostartDefinition("win32", "/home/someone", command), undefined);
});
