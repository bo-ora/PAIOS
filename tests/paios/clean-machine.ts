import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { writeFixtureFile } from "./fixtures.js";
import {
  loopbackBotApi,
  LoopbackModel,
  loopbackOllama,
  type LoopbackTelegram,
} from "./loopback.js";
import {
  type Finished,
  isAlive,
  until,
  writtenPid,
} from "./running-system.js";
import { checkout } from "./settings-documents.js";
import type { GuideCommands, GuideStep, GuideSystem } from "./setup-guide.js";
import { trackedPaths } from "./tracked-files.js";

const preload = new URL("./loopback-preload.js", import.meta.url).href;

function npmProgram(): string {
  const beside = join(
    dirname(dirname(realpathSync(process.execPath))),
    "lib/node_modules/npm/bin/npm-cli.js",
  );
  const program = [process.env.npm_execpath ?? "", beside].find(
    (path) => path.endsWith("npm-cli.js") && existsSync(path),
  );
  if (program === undefined) {
    throw new Error("There is no npm to run the build with.");
  }
  return program;
}

const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;

/**
 * A machine with only what the guide asks for, and a copy of the tracked files.
 * Every command is the real one except those that download: `brew`, `nvm`,
 * `npm ci`, `curl`, and `ollama pull` take what they bring from this machine.
 * PAIOS itself is unchanged; its requests reach the servers of the test.
 */
export class CleanMachine {
  readonly #folder = realpathSync(mkdtempSync(join(tmpdir(), "paios-clean-")));
  readonly home = join(this.#folder, "home");
  readonly root = join(this.home, "PAIOS");
  readonly dataRoot = join(this.root, ".local", "paios", "knowledge");
  /** What is installed; the commands of the system follow on the path. */
  readonly #bin = join(this.#folder, "bin");
  /** What a download would bring. */
  readonly #store = join(this.#folder, "store");
  readonly #telegram: LoopbackTelegram;
  readonly #model = new LoopbackModel("AA1234", () => this.#models());

  private constructor(system: GuideSystem, telegram: LoopbackTelegram) {
    this.#telegram = telegram;
    for (const path of [this.root, this.#bin, this.#store]) {
      mkdirSync(path, { recursive: true });
    }
    this.#install(system);
    for (const path of trackedPaths(checkout)) {
      cpSync(join(checkout, path), join(this.root, path), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
    writeFixtureFile(
      this.home,
      ".gitconfig",
      "[user]\n\tname = Owner\n\temail = owner@example.invalid\n",
    );
    const git = (...args: string[]): void => {
      execFileSync("git", args, { cwd: this.root, env: this.#environment() });
    };
    git("init", "--quiet");
    git("add", "--all");
    git("commit", "--quiet", "--message", "The tracked files");
  }

  static async open(
    system: GuideSystem,
    telegram: LoopbackTelegram,
  ): Promise<CleanMachine> {
    const machine = new CleanMachine(system, telegram);
    await machine.#model.listen();
    return machine;
  }

  /** Models that were pulled; undefined while the service does not run. */
  #models(): string[] | undefined {
    const pulled = join(this.#store, "pulled");
    if (!existsSync(join(this.#store, "serving"))) {
      return undefined;
    }
    return existsSync(pulled)
      ? readFileSync(pulled, "utf8").trim().split("\n")
      : [];
  }

  #script(folder: string, name: string, text: string): void {
    writeFileSync(join(folder, name), `#!/bin/sh\nset -e\n${text}`, {
      mode: 0o755,
    });
  }

  #install(system: GuideSystem): void {
    const bin = quoted(this.#bin);
    const store = quoted(this.#store);
    const node = quoted(process.execPath);
    const npm = `${node} ${quoted(npmProgram())}`;

    // The lock file is held against package.json, and the packages against it.
    this.#script(
      this.#store,
      "npm",
      `export NPM_CONFIG_UPDATE_NOTIFIER=false
if [ "$*" = ci ]; then
    ${npm} ci --dry-run --offline --ignore-scripts --no-audit --no-fund >/dev/null
    rm -rf node_modules
    cp -R ${quoted(join(checkout, "node_modules"))} node_modules
    exec ${npm} ls --all >/dev/null
fi
exec ${npm} "$@"
`,
    );
    this.#script(this.#store, "ffmpeg", 'echo "ffmpeg version 8.0"\n');
    this.#script(this.#store, "whisper-cli", 'echo "whisper.cpp 1.8"\n');
    this.#script(
      this.#store,
      "ollama",
      `case "$1" in
--version) echo "ollama version is 0.12" ;;
pull)
    [ -e ${store}/serving ] || { echo "could not connect to ollama" >&2; exit 1; }
    echo "$2" >>${store}/pulled ;;
*) exit 64 ;;
esac
`,
    );
    this.#script(
      this.#bin,
      "curl",
      `for url; do :; done
case "$url" in
https://ollama.com/install.sh)
    echo "cp ${store}/ollama ${bin}/ollama && touch ${store}/serving" ;;
https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-*.bin)
    while [ "$1" != -o ]; do shift; done
    echo "a model" >"$2" ;;
*) echo "curl: nothing is at $url" >&2; exit 22 ;;
esac
`,
    );
    // As the real one: loading it fails when the version of .nvmrc is missing.
    writeFixtureFile(
      this.home,
      ".nvm/nvm.sh",
      `nvm() {
    case "$1" in
    install)
        [ "$(cat .nvmrc)" = 24 ] || return 1
        ln -sf ${node} ${bin}/node
        cp ${store}/npm ${bin}/npm ;;
    use) [ -e ${bin}/node ] || return 3 ;;
    *) return 127 ;;
    esac
}
[ "\${1-}" = --no-use ] || nvm use
`,
    );
    this.#script(
      this.#bin,
      "uname",
      `[ "$*" != -s ] || { echo ${system === "macOS" ? "Darwin" : "Linux"}; exit; }
exec /usr/bin/uname "$@"
`,
    );
    if (system === "macOS") {
      this.#script(
        this.#bin,
        "brew",
        `case "$*" in
--prefix) echo ${bin} ;;
"bundle --file="*)
    sed -n 's/^brew "\\([^"]*\\)".*/\\1/p' "\${2#--file=}" | while read -r name; do
        case "$name" in
        git | python) ;;
        whisper-cpp) cp ${store}/whisper-cli ${bin}/ ;;
        ffmpeg | ollama) cp "${this.#store}/$name" ${bin}/ ;;
        *) echo "No formula is known by the name $name" >&2; exit 1 ;;
        esac
    done ;;
"services start ollama") [ -e ${bin}/ollama ] && touch ${store}/serving ;;
*) exit 64 ;;
esac
`,
      );
    }
  }

  #environment(): Record<string, string> {
    return {
      PATH: `${this.#bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: this.home,
      TMPDIR: tmpdir(),
      [loopbackBotApi]: this.#telegram.address,
      [loopbackOllama]: this.#model.listening ? this.#model.address : "",
      NODE_OPTIONS: `--import=${preload}`,
    };
  }

  /** Types commands into a new terminal; the first that fails ends it. */
  async type(commands: string): Promise<Finished> {
    return new Promise((resolve, reject) => {
      const child: ChildProcess = spawn(
        "/bin/bash",
        ["-c", `. "$HOME/.nvm/nvm.sh" --no-use\nset -eo pipefail\n${commands}`],
        { cwd: this.root, env: this.#environment(), stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout?.setEncoding("utf8").on("data", (text: string) => {
        stdout += text;
      });
      child.stderr?.setEncoding("utf8").on("data", (text: string) => {
        stderr += text;
      });
      child.on("error", reject);
      child.on("close", (code) => {
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  }

  /** Does a step as it is written. Gives what each block of commands printed. */
  async follow(
    step: GuideStep,
    values: Readonly<Record<string, string | undefined>>,
  ): Promise<string[]> {
    const printed: string[] = [];
    for (const part of step.parts) {
      printed.push(await this.#follow(step, part));
    }
    for (const name of step.fills) {
      if (!(name in values)) {
        throw new Error(`Step ${String(step.number)} asks for ${name}.`);
      }
      this.#fill(name, values[name]);
    }
    return printed;
  }

  async #follow(step: GuideStep, part: GuideCommands): Promise<string> {
    const { exitCode, stdout, stderr } = await this.type(part.commands);
    if (exitCode !== 0) {
      throw new Error(
        `Step ${String(step.number)}, ${step.title}: ${String(exitCode)}\n${stdout}${stderr}`,
      );
    }
    if (part.prints !== undefined && !stdout.trimEnd().endsWith(part.prints)) {
      throw new Error(
        `Step ${String(step.number)} prints something else:\n${stdout}${stderr}`,
      );
    }
    return stdout;
  }

  /** Edits a line of the settings file; without a value, it only counts from now on. */
  #fill(name: string, value: string | undefined): void {
    const path = join(this.root, ".local", "secrets.env");
    const text = readFileSync(path, "utf8");
    const line = new RegExp(`^(?:# )?${name}=(.*)$`, "m");
    if (!line.test(text)) {
      throw new Error(`The settings file has no line for ${name}.`);
    }
    writeFileSync(
      path,
      text.replace(line, (_, old: string) => `${name}=${value ?? old}`),
    );
  }

  /** What Git sees as changed by the setup. */
  changes(): string {
    return execFileSync("git", ["status", "--porcelain"], {
      cwd: this.root,
      env: this.#environment(),
      encoding: "utf8",
    });
  }

  /** The process id of the assistant, while it runs. */
  get pid(): number | undefined {
    const pid = writtenPid(this.dataRoot);
    return pid !== undefined && isAlive(pid) ? pid : undefined;
  }

  async close(): Promise<void> {
    const { pid } = this;
    if (pid !== undefined) {
      process.kill(pid, "SIGKILL");
      await until(() => !isAlive(pid), "the assistant is gone");
    }
    await this.#model.close();
    rmSync(this.#folder, { recursive: true, force: true });
  }
}
