import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";

/** What the login service of the machine is told to run. */
export interface ServiceDefinition {
  program: readonly string[];
  folder: string;
  environment: Readonly<Record<string, string>>;
  output: string;
  errors: string;
  umask: number;
  startsAtLogin: boolean;
  /** Started again after a failure, and not after a normal end. */
  restartsOnlyAfterFailure: boolean;
}

/** Reads a launchd definition with the tool of the system itself. */
export function readLaunchAgent(path: string): ServiceDefinition {
  const json = execFileSync(
    "/usr/bin/plutil",
    ["-convert", "json", "-o", "-", path],
    { encoding: "utf8" },
  );
  const agent = JSON.parse(json) as {
    ProgramArguments: string[];
    WorkingDirectory: string;
    EnvironmentVariables: Record<string, string>;
    StandardOutPath: string;
    StandardErrorPath: string;
    Umask: number;
    RunAtLoad: boolean;
    KeepAlive: { SuccessfulExit?: boolean };
  };
  return {
    program: agent.ProgramArguments,
    folder: agent.WorkingDirectory,
    environment: agent.EnvironmentVariables,
    output: agent.StandardOutPath,
    errors: agent.StandardErrorPath,
    umask: agent.Umask,
    startsAtLogin: agent.RunAtLoad,
    restartsOnlyAfterFailure: agent.KeepAlive.SuccessfulExit === false,
  };
}

/** Takes doubled signs as one; systemd would put something else for a single one. */
function undoubled(text: string, sign: "%" | "$"): string {
  const parts = text.split(sign + sign);
  if (parts.some((part) => part.includes(sign))) {
    throw new Error(`A single ${sign} in: ${text}`);
  }
  return parts.join(sign);
}

const unescaped = (text: string): string => undoubled(text, "%");

/** The quoted words of a line, as systemd takes them apart. */
function quotedWords(line: string): string[] {
  const words = [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(
    ([, word = ""]) => unescaped(word.replace(/\\(.)/g, "$1")),
  );
  if (line.replace(/"(?:[^"\\]|\\.)*"/g, "").trim() !== "") {
    throw new Error(`Not only quoted words: ${line}`);
  }
  return words;
}

export function parseUnit(text: string): ServiceDefinition {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const [, name, value] = /^(\w+)=(.*)$/.exec(line) ?? [];
    if (name !== undefined && value !== undefined) {
      values.set(name, value);
    }
  }
  const take = (name: string): string => {
    const value = values.get(name);
    if (value === undefined) {
      throw new Error(`The unit has no ${name}.`);
    }
    return value;
  };
  const appended = (name: string): string => {
    const [, path] = /^append:(.*)$/.exec(take(name)) ?? [];
    if (path === undefined) {
      throw new Error(`${name} does not append.`);
    }
    return unescaped(path);
  };
  return {
    // Only here does systemd put variables in place of dollar signs.
    program: quotedWords(take("ExecStart")).map((word) => undoubled(word, "$")),
    folder: unescaped(take("WorkingDirectory")),
    environment: Object.fromEntries(
      quotedWords(take("Environment")).map((entry) => {
        const at = entry.indexOf("=");
        return [entry.slice(0, at), entry.slice(at + 1)];
      }),
    ),
    output: appended("StandardOutput"),
    errors: appended("StandardError"),
    umask: Number.parseInt(take("UMask"), 8),
    startsAtLogin: take("WantedBy") === "default.target",
    restartsOnlyAfterFailure: take("Restart") === "on-failure",
  };
}

/** What the machine finds in a home folder when its owner logs in. */
function servicesAtLogin(home: string): ServiceDefinition[] {
  const folder =
    process.platform === "darwin"
      ? join(home, "Library", "LaunchAgents")
      : join(home, ".config", "systemd", "user", "default.target.wants");
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder)
    .map((name) => realpathSync(join(folder, name)))
    .map((path) =>
      process.platform === "darwin"
        ? readLaunchAgent(path)
        : parseUnit(readFileSync(path, "utf8")),
    )
    .filter(({ startsAtLogin }) => startsAtLogin);
}

/**
 * Does what launchd or systemd does at a login, in place of them: starts each
 * service exactly as its definition says, with the little a login supplies.
 */
export function logIn(
  home: string,
  extra: Readonly<Record<string, string>>,
): ChildProcess[] {
  return servicesAtLogin(home).map((service) => {
    const [command = "", ...args] = service.program;
    const output = openSync(service.output, "a", 0o666 & ~service.umask);
    const errors = openSync(service.errors, "a", 0o666 & ~service.umask);
    const child = spawn(command, args, {
      cwd: service.folder,
      env: { HOME: home, PATH: "/usr/bin:/bin", ...extra, ...service.environment },
      stdio: ["ignore", output, errors],
    });
    closeSync(output);
    closeSync(errors);
    return child;
  });
}
