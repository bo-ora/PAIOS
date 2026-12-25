import * as assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ModelError } from "../../src/paios/synthesis/model-error.js";
import {
  inScratchFolder,
  runModel,
  type ModelRun,
} from "../../src/paios/synthesis/subprocess.js";

function node(script: string, input = ""): ModelRun {
  return {
    command: process.execPath,
    args: ["--eval", script],
    input,
    env: { ONLY: "this" },
    cwd: tmpdir(),
  };
}

test("a run gets its input and environment and gives its output and status", async () => {
  const result = await runModel(
    node(
      "process.stdin.on('data', (d) => process.stdout.write(d)).on('end', () => { process.stdout.write(`${process.env.ONLY} ${process.env.PATH}`); process.exitCode = 3; })",
      "привіт ".repeat(50_000),
    ),
  );
  assert.equal(result.status, 3);
  assert.equal(result.stdout, `${"привіт ".repeat(50_000)}this undefined`);
});

test("a program that does not read its input is no failure of ours", async () => {
  const { stdout } = await runModel(node("console.log('done'); process.exit()", "x".repeat(1_000_000)));
  assert.equal(stdout, "done\n");
});

test("a missing program is a model error", async () => {
  await assert.rejects(
    runModel({ ...node(""), command: "paios-no-such-program" }),
    (error) => error instanceof ModelError && error.message.includes("not installed"),
  );
});

test("a run that takes too long is ended with everything it started", async () => {
  await inScratchFolder(async ({ files }) => {
    const mark = join(files, "alive");
    const child = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(mark)}, ""), 700)`;
    await assert.rejects(
      runModel(
        node(`require("node:child_process").spawn(process.execPath, ["--eval", ${JSON.stringify(child)}], { stdio: "inherit" }); setInterval(() => {}, 1000)`),
        { timeoutMs: 400 },
      ),
      (error) => error instanceof ModelError && error.message.includes("in time"),
    );
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.ok(!existsSync(mark));
  });
});

test("a run that writes without end is ended", async () => {
  await assert.rejects(
    runModel(node("setInterval(() => process.stdout.write('x'.repeat(100000)), 1)"), {
      maxOutputBytes: 1_000_000,
    }),
    ModelError,
  );
});

test("the scratch folder is empty where the program works, and removed", async () => {
  let kept = "";
  await assert.rejects(
    inScratchFolder(({ work, files }) => {
      kept = files;
      writeFileSync(join(files, "a"), "");
      assert.ok(existsSync(work) && !existsSync(join(work, "a")));
      return Promise.reject(new Error("stopped"));
    }),
    /stopped/,
  );
  assert.ok(!existsSync(kept));
});
