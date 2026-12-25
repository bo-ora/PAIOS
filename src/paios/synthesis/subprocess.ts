import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ModelError } from "./model-error.js";

/** One run of a vendor's command line tool (ADR-0009 §6). */
export interface ModelRun {
  command: string;
  args: readonly string[];
  /** Given on standard input: arguments are visible to every process. */
  input: string;
  /** The whole environment; nothing is inherited. */
  env: Readonly<Record<string, string>>;
  cwd: string;
}

export interface ModelRunResult {
  /** `null` when a signal ended the program. */
  status: number | null;
  stdout: string;
}

/** Rejects with a `ModelError` when the program cannot run to its end. */
export type ModelRunner = (run: ModelRun) => Promise<ModelRunResult>;

/** Gives an empty folder to work in and one for files beside it, for one run. */
export async function inScratchFolder<T>(
  use: (folder: { work: string; files: string }) => Promise<T>,
): Promise<T> {
  const files = mkdtempSync(join(tmpdir(), "paios-model-"));
  try {
    const work = join(files, "work");
    mkdirSync(work);
    return await use({ work, files });
  } finally {
    rmSync(files, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * Starts the program in a process group of its own. So a stop signal from the
 * keyboard does not cut off the answer in hand, and a run that takes too long
 * ends together with everything it started.
 */
export function runModel(
  { command, args, input, env, cwd }: ModelRun,
  { timeoutMs = 180_000, maxOutputBytes = 8_000_000 } = {},
): Promise<ModelRunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let failure: ModelError | undefined;
    const end = (reason: string): void => {
      failure ??= new ModelError(`${command} ${reason}.`);
      try {
        if (child.pid !== undefined) {
          process.kill(-child.pid, "SIGKILL");
        }
      } catch {
        // It has ended by itself.
      }
    };
    const timer = setTimeout(() => end("gave no answer in time"), timeoutMs);
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxOutputBytes) {
        end("wrote too much");
      } else {
        chunks.push(chunk);
      }
    });
    // A program may end without reading its input; its status tells the rest.
    child.stdin.on("error", () => undefined);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        new ModelError(
          error.code === "ENOENT"
            ? `${command} is not installed or not on the PATH.`
            : `${command} could not be started.`,
        ),
      );
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      if (failure === undefined) {
        resolve({ status, stdout: Buffer.concat(chunks).toString("utf8") });
      } else {
        reject(failure);
      }
    });
    child.stdin.end(input);
  });
}
