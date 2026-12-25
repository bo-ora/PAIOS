import * as assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  copyFileSync,
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  runCli as runCliAsync,
  runCliSync as runCli,
} from "../../src/paios/cli.js";
import { formatHuman } from "../../src/paios/format.js";
import type { FetchLike } from "../../src/paios/http-fetch.js";
import { addNote } from "../../src/paios/knowledge/records.js";
import { createPeople, Grant } from "../../src/paios/people/people.js";
import { stopOnSignals } from "../../src/paios/stop-signal.js";
import type { MainModel } from "../../src/paios/synthesis/select.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { createSpool } from "../../src/paios/telegram/spool.js";
import type { ProjectStatus } from "../../src/paios/types.js";
import {
  calendarHost,
  FakeGoogle,
  googleCredentials,
  tokenHost,
} from "./fake-google.js";
import {
  createRepositoryFixture,
  type RepositoryFixture,
  writeFixtureFile,
} from "./fixtures.js";
import { until } from "./running-system.js";
import { inboundFor, jsonResponse, textBody, textUpdate } from "./telegram-fakes.js";

function tagsFetch(models: string[]): FetchLike {
  return (url) => {
    if (url.includes("/api/tags")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ models: models.map((name) => ({ name })) }),
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      });
    }
    return Promise.resolve({
      ok: false,
      status: 404,
      json: () => Promise.resolve({}),
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
    });
  };
}

/** A long poll that the person at the terminal ends once `done` holds, or soon. */
function stoppingPoll(done: () => boolean): {
  signal: AbortSignal;
  poll: () => Promise<never>;
} {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    poll: async () => {
      const deadline = Date.now() + 10_000;
      while (!done() && Date.now() < deadline) {
        await new Promise(setImmediate);
      }
      controller.abort();
      throw new Error("aborted");
    },
  };
}

let fixtures: RepositoryFixture[] = [];

function fixture(validationPasses = true): RepositoryFixture {
  const created = createRepositoryFixture({ validationPasses });
  fixtures.push(created);
  return created;
}

afterEach(() => {
  for (const created of fixtures) {
    created.cleanup();
  }
  fixtures = [];
});

function captureIo(): {
  stdout: string[];
  stderr: string[];
  io: { stdout: (text: string) => void; stderr: (text: string) => void };
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    io: {
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    },
  };
}

test("status --json prints the stable status shape and exits zero", () => {
  const { root } = fixture();
  const captured = captureIo();

  const exitCode = runCli(["status", "--json"], root, captured.io);
  const output = JSON.parse(captured.stdout.join("")) as {
    git: { branch: string };
    roadmap: { path: string; currentPhase: { id: number } };
    technicalDebt: { path: string };
    warnings: string[];
  };

  assert.equal(exitCode, 0);
  assert.equal(output.git.branch, "master");
  assert.equal(output.roadmap.path, "docs/ROADMAP.md");
  assert.equal(output.roadmap.currentPhase.id, 0);
  assert.equal(output.technicalDebt.path, "docs/TECH_DEBT.md");
  assert.deepEqual(output.warnings, []);
  assert.deepEqual(captured.stderr, []);
});

test("human and JSON modes render equivalent status facts", () => {
  const { root } = fixture();
  const jsonCapture = captureIo();
  const humanCapture = captureIo();

  assert.equal(runCli(["status", "--json"], root, jsonCapture.io), 0);
  assert.equal(runCli(["status"], root, humanCapture.io), 0);

  const status = JSON.parse(jsonCapture.stdout.join("")) as ProjectStatus;
  assert.equal(humanCapture.stdout.join(""), formatHuman(status));
  assert.match(humanCapture.stdout.join(""), /Git: master — clean/);
  assert.match(
    humanCapture.stdout.join(""),
    /Current phase: 0 — Development Operating System \[in-progress\]/,
  );
  assert.match(
    humanCapture.stdout.join(""),
    /Technical debt: critical 0, high 0, medium 1, low 1/,
  );
  assert.match(
    humanCapture.stdout.join(""),
    /Next action: Implement the next verified task\./,
  );
});

test("validation failure prints available status and exits one", () => {
  const { root } = fixture(false);
  const captured = captureIo();

  const exitCode = runCli(["status", "--json"], root, captured.io);
  const output = JSON.parse(captured.stdout.join("")) as {
    validation: { passed: boolean; errors: string[] };
    roadmap: { currentPhase: { id: number } };
  };

  assert.equal(exitCode, 1);
  assert.equal(output.validation.passed, false);
  assert.ok(
    output.validation.errors.includes(
      "evals/codex/scenarios/invalid.json: assertions must be a non-empty list",
    ),
  );
  assert.equal(output.roadmap.currentPhase.id, 0);
});

test("invalid usage exits two without collecting status", () => {
  const { root } = fixture();
  const captured = captureIo();

  const exitCode = runCli(["unknown"], root, captured.io);

  assert.equal(exitCode, 2);
  assert.deepEqual(captured.stdout, []);
  assert.equal(
    captured.stderr.join(""),
    "Usage: ./paios status [--json]\n" +
      "Usage:\n" +
      "  ./paios knowledge doctor\n" +
      "  ./paios knowledge add-note [--title TITLE] [--text TEXT] [--data-root PATH]\n" +
      "  ./paios knowledge show RECORD_ID [--data-root PATH]\n" +
      "  ./paios knowledge add-file PATH [--data-root PATH]\n" +
      "  ./paios knowledge add-audio PATH [--data-root PATH]\n" +
      "  ./paios knowledge index PATH [--data-root PATH]\n" +
      "  ./paios knowledge ingest-inbox [--data-root PATH]\n" +
      "  ./paios knowledge search QUERY [--data-root PATH]\n" +
      "  ./paios knowledge rebuild [--data-root PATH]\n" +
      "  ./paios knowledge backup DESTINATION [--data-root PATH]\n" +
      "  ./paios knowledge restore BACKUP --data-root EMPTY_DESTINATION\n",
  );
});

test("both CLI modes leave Git and tracked files unchanged", () => {
  const { root } = fixture();
  const beforeStatus = execFile("git", ["status", "--porcelain=v1", "-z"], root);
  const tracked = execFile("git", ["ls-files"], root)
    .split(/\r?\n/)
    .filter((path) => path.length > 0);
  const beforeFiles = tracked.map((path) => readFileSync(join(root, path)));

  assert.equal(runCli(["status"], root, captureIo().io), 0);
  assert.equal(runCli(["status", "--json"], root, captureIo().io), 0);

  assert.equal(
    execFile("git", ["status", "--porcelain=v1", "-z"], root),
    beforeStatus,
  );
  assert.deepEqual(
    tracked.map((path) => readFileSync(join(root, path))),
    beforeFiles,
  );
});

test("unrecoverable errors do not expose absolute paths", () => {
  const captured = captureIo();
  const secretPath = "/private/example/paios";

  const exitCode = runCli(["status"], secretPath, captured.io);

  assert.equal(exitCode, 2);
  assert.equal(
    captured.stderr.join(""),
    "Unable to collect PAIOS status from the current repository.\n",
  );
  assert.doesNotMatch(captured.stderr.join(""), /private|example/);
});

test("wrapper fails clearly when compiled output is absent", () => {
  const { root } = fixture();
  const wrapper = join(root, "paios");
  copyFileSync(join(process.cwd(), "paios"), wrapper);
  chmodSync(wrapper, 0o755);

  const result = spawnSync(wrapper, ["status"], {
    cwd: root,
    encoding: "utf8",
  });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /compiled CLI not found/i);
  assert.match(result.stderr, /npm run build/);
});

test("a wrong data folder is named, not reported as a missing Git repository", () => {
  const { root } = fixture();
  // Refused before the assistant exists, and this program can reach no service.
  const entry = fileURLToPath(new URL("./loopback-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [entry, "telegram", "serve"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      TELEGRAM_BOT_TOKEN: "not-a-token",
      TELEGRAM_OWNER_ID: "100",
      PAIOS_DATA_ROOT: join(root, "not-ignored"),
    },
  });

  assert.equal(result.status, 2);
  assert.equal(
    result.stderr,
    "Knowledge data root inside the repository must be ignored by Git.\n",
  );
});

function execFile(command: string, args: string[], root: string): string {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("telegram doctor reports ready and exits zero when configured", async () => {
  const { root } = fixture();
  // As in the real repository; the doctor refuses a data folder Git would take.
  writeFixtureFile(root, ".gitignore", ".local/\n");
  const captured = captureIo();
  const exitCode = await runCliAsync(["telegram", "doctor"], root, captured.io, {
    environment: {
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_ALLOWED_CHAT_IDS: "100",
      PAIOS_SYNTHESIS_MODEL: "llama3.1:8b",
    },
    stdin: () => "",
    fetch: tagsFetch(["llama3.1:8b"]),
  });
  assert.equal(exitCode, 0);
  assert.match(captured.stdout.join(""), /Assistant: ready/);
});

test("telegram doctor exits non-zero when the token is missing", async () => {
  const { root } = fixture();
  const captured = captureIo();
  const exitCode = await runCliAsync(["telegram", "doctor"], root, captured.io, {
    environment: {},
    stdin: () => "",
    fetch: tagsFetch([]),
  });
  assert.equal(exitCode, 1);
  assert.match(captured.stdout.join(""), /token: missing/);
});

test("telegram serve refuses to start without configuration", async () => {
  const { root } = fixture();
  const captured = captureIo();
  const exitCode = await runCliAsync(["telegram", "serve"], root, captured.io, {
    environment: {},
    stdin: () => "",
    fetch: tagsFetch([]),
  });
  assert.equal(exitCode, 2);
  assert.deepEqual(captured.stdout, []);
});

test("telegram serve refuses an unknown time zone", async () => {
  const { root } = fixture();
  const captured = captureIo();
  const exitCode = await runCliAsync(["telegram", "serve"], root, captured.io, {
    environment: {
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_OWNER_ID: "100",
      PAIOS_TIME_ZONE: "Europe/Atlantis",
    },
    stdin: () => "",
    fetch: tagsFetch([]),
  });
  assert.equal(exitCode, 2);
  assert.match(captured.stderr.join(""), /PAIOS_TIME_ZONE/);
});

test("telegram serve dates its sources in the configured time zone", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    addNote(dataRoot, { title: "Car", content: "the car plate is AA1234" });
    // 25 hours apart, so their dates always differ.
    for (const [index, zone] of ["Pacific/Kiritimati", "Pacific/Pago_Pago"].entries()) {
      const day = (): string =>
        new Date().toLocaleDateString("sv-SE", { timeZone: zone });
      const before = day();
      const batches = [[textUpdate(index + 1, 100, "/ask car plate")]];
      let reply = "";
      const stop = stoppingPoll(() => reply !== "");
      const fetch: FetchLike = (url, init) => {
        if (url.includes("/getUpdates")) {
          const batch = batches.shift();
          return batch === undefined
            ? stop.poll()
            : Promise.resolve(jsonResponse({ ok: true, result: batch }));
        }
        if (url.includes("/api/chat")) {
          return Promise.resolve(jsonResponse({ message: { content: "AA1234" } }));
        }
        if (url.includes("/sendMessage")) {
          reply = (JSON.parse(textBody(init)) as { text: string }).text;
        }
        return Promise.resolve(
          jsonResponse({ ok: true, result: { id: 1, username: "bot" } }),
        );
      };
      assert.equal(
        await runCliAsync(["telegram", "serve"], root, captureIo().io, {
          environment: {
            TELEGRAM_BOT_TOKEN: "123:abc",
            TELEGRAM_OWNER_ID: "100",
            PAIOS_DATA_ROOT: dataRoot,
            PAIOS_TIME_ZONE: zone,
          },
          stdin: () => "",
          fetch,
          signal: stop.signal,
        }),
        0,
      );
      assert.ok(
        [before, day()].some((date) => reply.includes(`1. Car, ${date},`)),
        reply,
      );
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve opens the owner library to the owner's private chat only", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    const note = addNote(dataRoot, { content: "written in the terminal" });
    const show = `/show ${note.id}`;
    const batches = [[textUpdate(1, 100, show), textUpdate(2, -500, show)]];
    const sent: { chat_id: string; text: string }[] = [];
    const stop = stoppingPoll(() => sent.length === 2);
    const fetch: FetchLike = (url, init) => {
      if (url.includes("/getUpdates")) {
        const batch = batches.shift();
        return batch === undefined
          ? stop.poll()
          : Promise.resolve(jsonResponse({ ok: true, result: batch }));
      }
      sent.push(
        JSON.parse(textBody(init)) as { chat_id: string; text: string },
      );
      return Promise.resolve(jsonResponse({ ok: true, result: {} }));
    };
    const captured = captureIo();
    assert.equal(
      await runCliAsync(["telegram", "serve"], root, captured.io, {
        environment: {
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_ALLOWED_CHAT_IDS: "100,-500",
          TELEGRAM_OWNER_ID: "100",
          PAIOS_DATA_ROOT: dataRoot,
        },
        stdin: () => "",
        fetch,
        signal: stop.signal,
      }),
      0,
    );
    assert.deepEqual(
      sent.map((reply) => reply.chat_id),
      ["100", "-500"],
    );
    assert.match(sent[0]?.text ?? "", /written in the terminal/);
    assert.equal(sent[1]?.text, `Record not found: ${note.id}`);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve knows the trusted people of the settings", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    const batches = [[textUpdate(1, 100, "/permissions wife")]];
    const sent: string[] = [];
    const stop = stoppingPoll(() => sent.length === 1);
    const fetch: FetchLike = (url, init) => {
      if (url.includes("/getUpdates")) {
        const batch = batches.shift();
        return batch === undefined
          ? stop.poll()
          : Promise.resolve(jsonResponse({ ok: true, result: batch }));
      }
      sent.push((JSON.parse(textBody(init)) as { text: string }).text);
      return Promise.resolve(jsonResponse({ ok: true, result: {} }));
    };
    assert.equal(
      await runCliAsync(["telegram", "serve"], root, captureIo().io, {
        environment: {
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_OWNER_ID: "100",
          TELEGRAM_TRUSTED_PEOPLE: "wife:222",
          PAIOS_DATA_ROOT: dataRoot,
        },
        stdin: () => "",
        fetch,
        signal: stop.signal,
      }),
      0,
    );
    assert.deepEqual(sent, ["wife may: ask, web search, reports."]);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram doctor counts the trusted people without naming them", async () => {
  const { root } = fixture();
  const captured = captureIo();
  await runCliAsync(["telegram", "doctor"], root, captured.io, {
    environment: {
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_OWNER_ID: "100",
      TELEGRAM_TRUSTED_PEOPLE: "wife:222,дружина:222,son:333",
    },
    stdin: () => "",
    fetch: tagsFetch([]),
  });
  const output = captured.stdout.join("");
  assert.match(output, /Trusted people: 2/);
  assert.doesNotMatch(output, /wife|222/);
});

/** What serve prints until its first poll, with this memory and these settings. */
async function startupOutput(
  dataRoot: string,
  settings: Record<string, string>,
): Promise<string> {
  const { root } = fixture();
  const captured = captureIo();
  const stop = stoppingPoll(() => true);
  assert.equal(
    await runCliAsync(["telegram", "serve"], root, captured.io, {
      environment: {
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_ALLOWED_CHAT_IDS: "100",
        PAIOS_DATA_ROOT: dataRoot,
        ...settings,
      },
      stdin: () => "",
      fetch: () => stop.poll(),
      signal: stop.signal,
    }),
    0,
  );
  return captured.stdout.join("");
}

test("telegram serve says at startup when no owner is set", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    assert.match(await startupOutput(dataRoot, {}), /TELEGRAM_OWNER_ID is not set/);
    assert.doesNotMatch(
      await startupOutput(dataRoot, { TELEGRAM_OWNER_ID: "100" }),
      /TELEGRAM_OWNER_ID/,
    );
    assert.match(
      await startupOutput(dataRoot, {
        TELEGRAM_OWNER_ID: "100",
        PAIOS_MAIN_MODEL: "claude-subscription",
      }),
      /leave this machine\..*morning brief.*own messages.*once a day/,
    );
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve names the model that the owner chose for the private chat", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    const people = createPeople(dataRoot, { ownerId: "100" });
    const grant = people.authorize(people.identify("100"), "manage permissions");
    assert.ok(grant instanceof Grant);
    const startsWith = (main: MainModel, chosen: MainModel): Promise<string> => {
      createChatRegistry(dataRoot).chooseModel(
        grant,
        { channel: "telegram", chatId: "100" },
        chosen,
      );
      return startupOutput(dataRoot, { TELEGRAM_OWNER_ID: "100", PAIOS_MAIN_MODEL: main });
    };
    assert.match(
      await startsWith("local", "claude-subscription"),
      /private chat is served by claude-subscription: .*leave this machine\..*morning brief/,
    );
    assert.doesNotMatch(
      await startsWith("claude-subscription", "local"),
      /leave this machine|morning brief/,
    );
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve starts with a store that cannot be read, and does not guess the model", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    writeFileSync(join(dataRoot, "knowledge.sqlite"), "not a database at all");
    assert.match(
      await startupOutput(dataRoot, { TELEGRAM_OWNER_ID: "100" }),
      /not known which model serves the owner's private chat/,
    );
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve logs JSON lines without the token or the message", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    const batches = [[textUpdate(1, 100, "my secret plan")]];
    const captured = captureIo();
    const stop = stoppingPoll(() =>
      captured.stdout.some((line) => line.includes('"handled"')),
    );
    const fetch: FetchLike = (url) => {
      if (url.includes("/getUpdates")) {
        const batch = batches.shift();
        return batch === undefined
          ? stop.poll()
          : Promise.resolve(jsonResponse({ ok: true, result: batch }));
      }
      if (url.endsWith("/api/chat")) {
        const content = JSON.stringify({ request: "remember" });
        return Promise.resolve(jsonResponse({ message: { content } }));
      }
      return Promise.resolve(jsonResponse({ ok: true, result: {} }));
    };
    assert.equal(
      await runCliAsync(["telegram", "serve"], root, captured.io, {
        environment: {
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_OWNER_ID: "100",
          PAIOS_DATA_ROOT: dataRoot,
        },
        stdin: () => "",
        fetch,
        signal: stop.signal,
      }),
      0,
    );
    const output = captured.stdout.join("");
    const events = output
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, string>);
    assert.ok(
      events.some(
        ({ event, outcome, workspace, time }) =>
          event === "message" &&
          outcome === "handled" &&
          workspace === "telegram:100" &&
          !Number.isNaN(Date.parse(time ?? "")),
      ),
      output,
    );
    assert.doesNotMatch(output, /123:abc|secret plan/);
    assert.match(output, /Stopping/);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve adds events with the Google sign-in and keeps it out of the log", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    const google = new FakeGoogle();
    const message = "add dentist on 2099-01-12 at 09:30";
    const batches = [[textUpdate(1, 100, message)]];
    const forms = [
      { request: "calendar" },
      {
        action: "add",
        title: "dentist",
        date: "2099-01-12",
        day_words: "on 2099-01-12",
        time: "09:30",
        time_words: "at 09:30",
      },
    ];
    const sent: string[] = [];
    const captured = captureIo();
    const stop = stoppingPoll(() =>
      captured.stdout.some((line) => line.includes('"event":"message"')),
    );
    const fetch: FetchLike = (url, init) => {
      if ([tokenHost, calendarHost].includes(new URL(url).hostname)) {
        return google.fetch(url, init);
      }
      if (url.includes("/getUpdates")) {
        const batch = batches.shift();
        return batch === undefined
          ? stop.poll()
          : Promise.resolve(jsonResponse({ ok: true, result: batch }));
      }
      if (url.endsWith("/api/chat")) {
        const content = JSON.stringify(forms.shift());
        return Promise.resolve(jsonResponse({ message: { content } }));
      }
      if (url.includes("/sendMessage")) {
        sent.push((JSON.parse(textBody(init)) as { text: string }).text);
      }
      return Promise.resolve(jsonResponse({ ok: true, result: {} }));
    };
    const { clientId, clientSecret, refreshToken } = googleCredentials;
    assert.equal(
      await runCliAsync(["telegram", "serve"], root, captured.io, {
        environment: {
          TELEGRAM_BOT_TOKEN: "123:abc",
          TELEGRAM_OWNER_ID: "100",
          PAIOS_TIME_ZONE: "Europe/Kyiv",
          PAIOS_DATA_ROOT: dataRoot,
          GOOGLE_CLIENT_ID: clientId,
          GOOGLE_CLIENT_SECRET: clientSecret,
          GOOGLE_REFRESH_TOKEN: refreshToken,
        },
        stdin: () => "",
        fetch,
        signal: stop.signal,
      }),
      0,
    );
    assert.deepEqual(sent, [
      "Added to the calendar: Dentist, 2099-01-12 09:30–10:30 (Europe/Kyiv).",
    ]);
    assert.deepEqual(
      [...google.events.values()].map(({ summary }) => summary),
      ["Dentist"],
    );
    const output = captured.stdout.join("");
    for (const secret of [clientSecret, refreshToken, "fake-access-token"]) {
      assert.ok(!output.includes(secret));
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("telegram serve ends and says why when Telegram refuses the token", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-serve-"));
  try {
    const captured = captureIo();
    const exitCode = await runCliAsync(["telegram", "serve"], root, captured.io, {
      environment: {
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_OWNER_ID: "100",
        PAIOS_DATA_ROOT: dataRoot,
      },
      stdin: () => "",
      fetch: () =>
        Promise.resolve(
          jsonResponse(
            { ok: false, error_code: 401, description: "Unauthorized" },
            { ok: false, status: 401 },
          ),
        ),
    });
    assert.equal(exitCode, 1);
    assert.match(captured.stderr.join(""), /401/);
    assert.doesNotMatch(captured.stderr.join(""), /123:abc/);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("the first stop signal asks, and the second ends the process", () => {
  for (const [first, second] of [["SIGINT", "SIGTERM"], ["SIGTERM", "SIGTERM"]] as const) {
    const source = new EventEmitter();
    let ends = 0;
    const { signal } = stopOnSignals(source, () => {
      ends += 1;
    });
    assert.equal(signal.aborted, false);
    source.emit(first);
    assert.equal(signal.aborted, true);
    assert.equal(ends, 0);
    source.emit(second);
    assert.equal(ends, 1);
  }
  const source = new EventEmitter();
  stopOnSignals(source).release();
  assert.deepEqual(source.eventNames(), []);
});

test("a second stop signal ends a blocked transcription at once, and not as a failure", async (t) => {
  const stopSignal = new URL("../../src/paios/stop-signal.js", import.meta.url).href;
  // A transcription blocks its thread in the same way.
  const transcription = `
    import { spawnSync } from "node:child_process";
    const program = "console.log('blocked'); setTimeout(() => {}, 20_000)";
    spawnSync(process.execPath, ["--eval", program], { stdio: ["ignore", 1, 2] });
  `;
  const program = `
    import { Worker } from "node:worker_threads";
    import { stopOnSignals } from ${JSON.stringify(stopSignal)};
    stopOnSignals().signal.addEventListener("abort", () => console.log("asked"));
    new Worker(${JSON.stringify(transcription)}, { eval: true });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", program], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => {
    child.kill("SIGKILL");
    child.stdout.destroy();
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    output += text;
  });
  await until(() => output.includes("blocked"), "the transcription runs");
  child.kill("SIGTERM");
  await until(() => output.includes("asked"), "the first signal is heard");
  assert.equal(child.exitCode, null);
  const ended = once(child, "exit");
  const secondAt = Date.now();
  child.kill("SIGTERM");
  assert.deepEqual(await ended, [0, null]);
  assert.ok(Date.now() - secondAt < 10_000, "it waited for the transcription");
});

test("backup says which messages it does not contain", async () => {
  const { root } = fixture();
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-cli-backup-"));
  try {
    addNote(dataRoot, { content: "kept" });
    const backup = async (name: string): Promise<string> => {
      const captured = captureIo();
      assert.equal(
        await runCliAsync(
          ["knowledge", "backup", join(dataRoot, "..", name), "--data-root", dataRoot],
          root,
          captured.io,
        ),
        0,
      );
      assert.match(captured.stdout.join(""), /Created knowledge backup/);
      return captured.stderr.join("");
    };
    const target = `${basename(dataRoot)}-copy`;
    try {
      assert.equal(await backup(`${target}-1`), "");
      const spool = createSpool(dataRoot);
      const update = inboundFor("text", { text: "waiting" });
      spool.put({ ...update, cursor: "1" });
      spool.setAside({ ...update, cursor: "2" });
      assert.match(await backup(`${target}-2`), /2 message\(s\).*not in this backup/);
    } finally {
      for (const number of [1, 2]) {
        rmSync(join(dataRoot, "..", `${target}-${number}`), {
          recursive: true,
          force: true,
        });
      }
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("an unknown telegram subcommand prints usage and exits two", async () => {
  const { root } = fixture();
  const captured = captureIo();
  const exitCode = await runCliAsync(["telegram", "wat"], root, captured.io, {
    environment: {},
    stdin: () => "",
    fetch: tagsFetch([]),
  });
  assert.equal(exitCode, 2);
});
