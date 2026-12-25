import {
  closeSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import type { CliContext, CliIo } from "../cli-context.js";
import { onlyInTerminal, systemVariable } from "../settings.js";
import { assistantDataRoot } from "./checks.js";
import { logPath, openLog } from "./log-file.js";
import { settingsFile, withSettingsFile } from "./settings-loader.js";

/**
 * Starting the assistant when the owner logs in (ADR-0009 §12). This only
 * writes the definition that launchd or systemd finds at the next login; it
 * never talks to either of them.
 */

export interface LoginCommand {
  program: readonly string[];
  folder: string;
  environment: Readonly<Record<string, string>>;
  log: string;
}

export interface AutostartDefinition {
  path: string;
  text: string;
  /** A link to the definition that switches it on, where the system wants one. */
  link?: string;
}

const agentLabel = "local.paios.assistant";
const unitName = "paios-assistant.service";
/** Ollama or the network may need a while after a login. */
const secondsBetweenStarts = 60;

function xml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function launchAgent({ program, folder, environment, log }: LoginCommand): string {
  const text = (value: string): string => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${text(agentLabel)}
  <key>ProgramArguments</key>
  <array>
${program.map((word) => `    ${text(word)}\n`).join("")}  </array>
  <key>WorkingDirectory</key>
  ${text(folder)}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(environment)
  .map(([name, value]) => `    <key>${xml(name)}</key>\n    ${text(value)}\n`)
  .join("")}  </dict>
  <key>StandardOutPath</key>
  ${text(log)}
  <key>StandardErrorPath</key>
  ${text(log)}
  <key>Umask</key>
  <integer>${String(0o077)}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>${String(secondsBetweenStarts)}</integer>
</dict>
</plist>
`;
}

function systemdUnit({ program, folder, environment, log }: LoginCommand): string {
  /** A percent sign starts a specifier everywhere in a unit. */
  const plain = (value: string): string => value.replaceAll("%", "%%");
  const quoted = (value: string): string =>
    `"${plain(value).replace(/[\\"]/g, "\\$&")}"`;
  // Only a command line has variables put into it.
  const word = (value: string): string => quoted(value).replaceAll("$", "$$$$");
  return `[Unit]
Description=PAIOS assistant

[Service]
ExecStart=${program.map(word).join(" ")}
WorkingDirectory=${plain(folder)}
Environment=${Object.entries(environment)
    .map(([name, value]) => quoted(`${name}=${value}`))
    .join(" ")}
StandardOutput=append:${plain(log)}
StandardError=append:${plain(log)}
UMask=0077
KillMode=mixed
Restart=on-failure
RestartSec=${String(secondsBetweenStarts)}
RestartPreventExitStatus=2

[Install]
WantedBy=default.target
`;
}

/** Where the definition belongs and what it says; undefined on other systems. */
export function autostartDefinition(
  platform: string,
  home: string,
  command: LoginCommand,
): AutostartDefinition | undefined {
  if (platform === "darwin") {
    return {
      path: join(home, "Library", "LaunchAgents", `${agentLabel}.plist`),
      text: launchAgent(command),
    };
  }
  if (platform === "linux") {
    const units = join(home, ".config", "systemd", "user");
    return {
      path: join(units, unitName),
      text: systemdUnit(command),
      link: join(units, "default.target.wants", unitName),
    };
  }
  return undefined;
}

function prepare(
  root: string,
  io: CliIo,
  context: CliContext,
  platform: string,
): { definition: AutostartDefinition; command: LoginCommand } | undefined {
  const { launch } = context;
  if (launch === undefined) {
    throw new Error("This program does not know how to start itself.");
  }
  const home = launch.environment[systemVariable.home] ?? "";
  if (home === "") {
    io.stderr("HOME is not set, so the place for the login service is unknown.\n");
    return undefined;
  }
  const extraCertificates =
    launch.environment[systemVariable.extraCertificates] ?? "";
  const command: LoginCommand = {
    program: [process.execPath, launch.program, "assistant", "serve"],
    folder: root,
    environment: {
      [systemVariable.path]: launch.environment[systemVariable.path] ?? "",
      ...(extraCertificates === ""
        ? {}
        : { [systemVariable.extraCertificates]: extraCertificates }),
    },
    log: logPath(assistantDataRoot(root, context.environment)),
  };
  const definition = autostartDefinition(platform, home, command);
  if (definition === undefined) {
    io.stderr("Starting at login works on macOS and Linux only.\n");
    return undefined;
  }
  return { definition, command };
}

export function switchAutostartOn(
  root: string,
  io: CliIo,
  context: CliContext,
  { platform = process.platform }: { platform?: string } = {},
): Promise<number> {
  const prepared = prepare(root, io, context, platform);
  if (prepared === undefined) {
    return Promise.resolve(1);
  }
  const { definition, command } = prepared;
  const values = [
    ...command.program,
    command.folder,
    command.log,
    ...Object.values(command.environment),
  ];
  // Neither format can carry one safely.
  if (values.some((value) => /\p{Cc}/u.test(value))) {
    io.stderr("A path or the PATH has a control character in it.\n");
    return Promise.resolve(1);
  }
  const missing = onlyInTerminal(
    context.launch?.environment ?? {},
    withSettingsFile(join(root, settingsFile), {}),
  );
  if (missing.length > 0) {
    io.stderr(
      `Set only in this terminal, so a start at login would miss it: ${missing.join(", ")}. Put it in ${settingsFile}, or unset it, and run this again. Nothing was changed.\n`,
    );
    return Promise.resolve(2);
  }

  // The service opens the log before the assistant runs, so it is made here.
  closeSync(openLog(assistantDataRoot(root, context.environment)).file);
  mkdirSync(dirname(definition.path), { recursive: true });
  const draft = `${definition.path}.new`;
  writeFileSync(draft, definition.text, { mode: 0o600 });
  renameSync(draft, definition.path);
  if (definition.link !== undefined) {
    mkdirSync(dirname(definition.link), { recursive: true });
    rmSync(definition.link, { force: true });
    symlinkSync(join("..", basename(definition.path)), definition.link);
  }
  io.stdout(
    `The assistant will start when you log in: ${definition.path}\nThis starts nothing now; './paios assistant start' does. Run this again after you update Node.js or move this folder.\n`,
  );
  return Promise.resolve(0);
}

export function switchAutostartOff(
  root: string,
  io: CliIo,
  context: CliContext,
  { platform = process.platform }: { platform?: string } = {},
): Promise<number> {
  const prepared = prepare(root, io, context, platform);
  if (prepared === undefined) {
    return Promise.resolve(1);
  }
  const { path, link } = prepared.definition;
  const wasOn = existsSync(path);
  if (link !== undefined) {
    rmSync(link, { force: true });
  }
  rmSync(path, { force: true });
  io.stdout(
    wasOn
      ? "The assistant will not start at the next login. One that runs now keeps running; './paios assistant stop' stops it.\n"
      : "Starting at login was not on.\n",
  );
  return Promise.resolve(0);
}
