import { type ChildProcess, execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createRepositoryFixture, writeFixtureFile } from "./fixtures.js";
import { logIn } from "./login.js";
import {
  loopbackBotApi,
  LoopbackModel,
  LoopbackTelegram,
} from "./loopback.js";

export interface Finished {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const program = fileURLToPath(new URL("./loopback-cli.js", import.meta.url));

export async function until(
  holds: () => boolean | Promise<boolean>,
  what: string,
): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!(await holds())) {
    if (Date.now() > deadline) {
      throw new Error(`It never came to this: ${what}`);
    }
    await delay(25);
  }
}

/** Whether a process with this id exists. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The process id the assistant with this data has written down. */
export function writtenPid(dataRoot: string): number | undefined {
  try {
    const { pid } = JSON.parse(
      readFileSync(join(dataRoot, "run", "state.json"), "utf8"),
    ) as { pid: number };
    return pid;
  } catch {
    return undefined;
  }
}

/**
 * A checkout of its own with a settings file, in which the real commands run as
 * processes. Telegram and the local model are servers on this machine.
 */
export class RunningSystem {
  readonly root: string;
  readonly dataRoot: string;
  /** The home folder of the owner, so that nothing touches the real one. */
  readonly home = mkdtempSync(join(tmpdir(), "paios-home-"));
  readonly telegram = new LoopbackTelegram();
  readonly model = new LoopbackModel("AA1234", () => ["llama3.1:8b"]);
  readonly #cleanup: () => void;
  readonly #started = new Set<number>();
  readonly #children: ChildProcess[] = [];

  private constructor() {
    const { root, cleanup } = createRepositoryFixture();
    this.root = root;
    this.#cleanup = cleanup;
    this.dataRoot = join(root, ".local", "paios", "knowledge");
    writeFixtureFile(root, ".gitignore", ".local/\n");
  }

  static async open(): Promise<RunningSystem> {
    const system = new RunningSystem();
    await Promise.all([system.telegram.listen(), system.model.listen()]);
    system.settings({});
    return system;
  }

  /** Fills in the settings file; `undefined` leaves a setting out. */
  settings(changes: Record<string, string | undefined>): void {
    const settings: Record<string, string | undefined> = {
      TELEGRAM_BOT_TOKEN: this.telegram.telegram.token,
      TELEGRAM_OWNER_ID: "100",
      TELEGRAM_TRUSTED_PEOPLE: "wife:222",
      PAIOS_TIME_ZONE: "Europe/Kyiv",
      OLLAMA_HOST: this.model.address,
      ...changes,
    };
    const lines = Object.entries(settings).flatMap(([name, value]) =>
      value === undefined ? [] : [`${name}='${value}'\n`],
    );
    writeFixtureFile(this.root, ".local/secrets.env", lines.join(""));
    chmodSync(join(this.root, ".local", "secrets.env"), 0o600);
  }

  /** Runs `./paios assistant <command>` to its end, in a terminal that has more set. */
  async run(
    command: string,
    terminal: Readonly<Record<string, string | undefined>> = {},
  ): Promise<Finished> {
    const finished = await new Promise<Finished>((resolve) => {
      const child = execFile(
        process.execPath,
        [program, "assistant", ...command.split(" ")],
        {
          cwd: this.root,
          env: {
            PATH: process.env.PATH,
            HOME: this.home,
            [loopbackBotApi]: this.telegram.address,
            ...terminal,
          },
        },
        (_error, stdout, stderr) => {
          resolve({ exitCode: child.exitCode ?? -1, stdout, stderr });
        },
      );
    });
    this.#remember();
    return finished;
  }

  /** The machine goes down: nothing gets a chance to finish. */
  async crash(): Promise<void> {
    const { pid } = this;
    if (pid === undefined || pid === process.pid) {
      throw new Error("There is no assistant to lose.");
    }
    process.kill(pid, "SIGKILL");
    await until(() => !isAlive(pid), "the assistant is gone");
  }

  /** The owner logs in; gives the ids of what the machine starts by itself. */
  logIn(): number[] {
    const children = logIn(this.home, {
      [loopbackBotApi]: this.telegram.address,
    });
    this.#children.push(...children);
    return children.flatMap(({ pid }) => (pid === undefined ? [] : [pid]));
  }

  /** How something started at a login ended; `null` while it runs. */
  exitCodeOf(pid: number | undefined): number | null {
    return this.#children.find((child) => child.pid === pid)?.exitCode ?? null;
  }

  get statePath(): string {
    return join(this.dataRoot, "run", "state.json");
  }

  get log(): string {
    const path = join(this.dataRoot, "run", "assistant.log");
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  }

  /** The process id the running assistant has written down. */
  get pid(): number | undefined {
    return writtenPid(this.dataRoot);
  }

  #remember(): void {
    // A test may hold the place of the assistant itself.
    if (this.pid !== undefined && this.pid !== process.pid) {
      this.#started.add(this.pid);
    }
  }

  async close(): Promise<void> {
    this.#remember();
    for (const pid of this.#started) {
      // Only what this system started, and only what still holds its place.
      if (pid === this.pid && isAlive(pid)) {
        process.kill(pid, "SIGKILL");
        await until(() => !isAlive(pid), "the assistant is gone");
      }
    }
    for (const child of this.#children) {
      if (child.exitCode === null && child.signalCode === null) {
        const ended = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGKILL");
        await ended;
      }
    }
    await Promise.all([this.telegram.close(), this.model.close()]);
    this.#cleanup();
    rmSync(this.home, { recursive: true, force: true });
  }
}
