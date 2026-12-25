import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

import { collectAudioDiagnostics } from "../knowledge/audio-diagnostics.js";
import {
  assertPrivateRepositoryPath,
  KnowledgeConfigurationError,
  resolveAudioToolConfiguration,
  resolveKnowledgeDataRoot,
} from "../knowledge/config.js";
import { inspectKnowledgeDatabase } from "../knowledge/database.js";
import { assertKnowledgeRuntime } from "../knowledge/runtime.js";
import { paintChart } from "../reports/paint-chart.js";
import { type Environment, setting, systemVariable } from "../settings.js";
import {
  resolveModelConfig,
  resolveWebSearch,
  TelegramConfigError,
} from "../telegram/config.js";
import type { MachineDiagnostics } from "../telegram/doctor.js";
import { settingsFile } from "./settings-loader.js";

/** The data folder of the settings; refuses one that Git would take. */
export function assistantDataRoot(
  root: string,
  environment: Environment,
): string {
  const configured = environment[setting.dataRoot];
  const dataRoot = resolveKnowledgeDataRoot({
    repositoryRoot: root,
    ...(configured === undefined ? {} : { environmentDataRoot: configured }),
  });
  assertPrivateRepositoryPath(root, dataRoot, "Knowledge data root");
  return dataRoot;
}

function isWritableFolder(path: string): boolean {
  if (!existsSync(path)) {
    const parent = dirname(path);
    return parent !== path && isWritableFolder(parent);
  }
  try {
    accessSync(path, constants.W_OK | constants.X_OK);
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Only looks: the first start upgrades the store, not the check before it. */
function checkStore(root: string, environment: Environment): {
  problem?: string;
  summary?: string;
} {
  let dataRoot: string;
  try {
    assertKnowledgeRuntime();
    dataRoot = assistantDataRoot(root, environment);
  } catch (error) {
    if (error instanceof KnowledgeConfigurationError) {
      return { problem: error.message };
    }
    return { problem: "This Node.js cannot run the knowledge store." };
  }
  if (!isWritableFolder(dataRoot)) {
    return { problem: `The data folder ${dataRoot} cannot be written.` };
  }
  switch (inspectKnowledgeDatabase(dataRoot)) {
    case "absent":
      return { summary: "Knowledge store: will be created" };
    case "current":
      return { summary: "Knowledge store: found" };
    case "older":
      return {
        summary:
          "Knowledge store: found; the next start upgrades it, so back it up first",
      };
    case "newer":
      return {
        problem: "The knowledge store was made by a newer version of PAIOS.",
      };
    case "unreadable":
      return { problem: `The knowledge store in ${dataRoot} cannot be opened.` };
  }
}

function isOnPath(command: string, environment: Environment): boolean {
  return (environment[systemVariable.path] ?? "").split(delimiter).some((folder) => {
    if (folder === "") {
      return false;
    }
    try {
      const path = join(folder, command);
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

/** The command line tools the settings ask for. */
function chosenTools(environment: Environment): string[] {
  const tools = new Set<string>();
  for (const choose of [
    () => resolveModelConfig(environment).main,
    () => resolveWebSearch(environment),
  ]) {
    try {
      const tool = choose();
      if (tool !== undefined && tool !== "local") {
        tools.add(tool.replace("-subscription", ""));
      }
    } catch (error) {
      // The doctor names a wrong setting itself.
      if (!(error instanceof TelegramConfigError)) {
        throw error;
      }
    }
  }
  return [...tools];
}

async function canPaint(): Promise<boolean> {
  try {
    await paintChart(
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
    );
    return true;
  } catch {
    return false;
  }
}

/** Looks at the machine: data folder, tools, charts. It changes nothing. */
export async function collectMachineDiagnostics(
  root: string,
  environment: Environment,
): Promise<MachineDiagnostics> {
  const store = checkStore(root, environment);
  const audio = collectAudioDiagnostics(
    resolveAudioToolConfiguration(root, environment),
  );
  const paints = await canPaint();
  return {
    problems: [
      ...(store.problem === undefined ? [] : [store.problem]),
      ...chosenTools(environment)
        .filter((tool) => !isOnPath(tool, environment))
        .map(
          (tool) =>
            `${tool} is not on the PATH, but the settings choose it; install it or change the setting.`,
        ),
    ],
    notices: [
      ...(audio.ready
        ? []
        : [
            `Voice messages: stored but not transcribed (run '(set -a; . ./${settingsFile}; ./paios knowledge doctor)')`,
          ]),
      ...(paints ? [] : ["Charts: not available (run 'npm ci')"]),
    ],
    summary: [
      ...(store.summary === undefined ? [] : [store.summary]),
      ...(audio.ready ? ["Voice messages: transcribed"] : []),
      ...(paints ? ["Charts: ready"] : []),
    ],
  };
}
