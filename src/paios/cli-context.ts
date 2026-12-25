import type { FetchLike } from "./http-fetch.js";
import type { Environment } from "./settings.js";
import type { ModelRunner } from "./synthesis/subprocess.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface CliContext {
  environment: Environment;
  stdin: () => string;
  fetch?: FetchLike;
  /** Runs the command line tool of a model subscription. */
  runModel?: ModelRunner;
  /** Asks a command that runs until it is stopped to finish. */
  signal?: AbortSignal;
  /** How this program is started once more, for the background. */
  launch?: {
    program: string;
    /** As this process got it: the new one reads the settings file itself. */
    environment: Environment;
  };
}

export function resolvedFetch(context: CliContext): FetchLike {
  return context.fetch ?? globalThis.fetch;
}
