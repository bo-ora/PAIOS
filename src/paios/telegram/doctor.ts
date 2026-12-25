import type { FetchLike } from "../http-fetch.js";
import { type Environment, setting } from "../settings.js";
import {
  resolveGoogleConfig,
  resolveModelConfig,
  resolveSynthesisConfig,
  resolveTelegramConfig,
  resolveTimeZone,
  resolveWebSearch,
  TelegramConfigError,
} from "./config.js";

/**
 * Phase 2 readiness diagnostics, mirroring the Phase 1 `doctor` pattern. Reports
 * whether the bot token, allowlist, owner, local Ollama runtime, and the
 * configured model are present. The summary never includes secret values.
 */
export interface TelegramDoctorResult {
  tokenConfigured: boolean;
  allowlistCount: number;
  ollamaReachable: boolean;
  modelPresent: boolean;
  ready: boolean;
  /** Everything that keeps the assistant from starting. */
  problems: string[];
  summary: string[];
}

/** What a look at this machine has found. */
export interface MachineDiagnostics {
  problems: string[];
  /** What is missing but not needed to start. */
  notices: string[];
  summary: string[];
}

function extractModelNames(payload: unknown): string[] {
  if (typeof payload === "object" && payload !== null) {
    const models = (payload as { models?: unknown }).models;
    if (Array.isArray(models)) {
      return models
        .map((entry) =>
          typeof entry === "object" && entry !== null
            ? (entry as { name?: unknown }).name
            : undefined,
        )
        .filter((name): name is string => typeof name === "string");
    }
  }
  return [];
}

const probeTimeoutMilliseconds = 5_000;

/** The models of the local model service; undefined when it does not answer. */
export async function probeLocalModels(
  host: string,
  fetch: FetchLike,
): Promise<string[] | undefined> {
  try {
    const response = await fetch(`${host}/api/tags`, {
      signal: AbortSignal.timeout(probeTimeoutMilliseconds),
    });
    return response.ok ? extractModelNames(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the service lists the model; it adds `:latest` to a name without a tag. */
export function isModelPulled(
  models: readonly string[] | undefined,
  name: string,
): boolean {
  const listed = /:[^/]*$/.test(name) ? name : `${name}:latest`;
  return models?.includes(listed) === true;
}

export async function collectTelegramDiagnostics(
  env: Environment,
  fetch: FetchLike,
  machine: MachineDiagnostics = { problems: [], notices: [], summary: [] },
): Promise<TelegramDoctorResult> {
  let tokenConfigured = false;
  let allowlistCount = 0;
  let ownerConfigured = false;
  let trustedCount = 0;
  const tokenMissing = (env[setting.telegramBotToken]?.trim() ?? "") === "";
  let problem: string | undefined;
  try {
    const config = resolveTelegramConfig(env);
    tokenConfigured = true;
    allowlistCount = config.allowedChatIds.size;
    ownerConfigured = config.ownerId !== undefined;
    // One person may have several aliases.
    trustedCount = new Set(config.trustedPeople.values()).size;
  } catch (error) {
    if (!(error instanceof TelegramConfigError)) {
      throw error;
    }
    problem = error.message;
  }

  let timeZone: string | undefined;
  let timeZoneProblem: string | undefined;
  try {
    timeZone = resolveTimeZone(env);
  } catch (error) {
    if (!(error instanceof TelegramConfigError)) {
      throw error;
    }
    timeZoneProblem = error.message;
  }

  let mainModel: string | undefined;
  let mainModelProblem: string | undefined;
  try {
    mainModel = resolveModelConfig(env).main;
  } catch (error) {
    if (!(error instanceof TelegramConfigError)) {
      throw error;
    }
    mainModelProblem = error.message;
  }

  let webSearch = "";
  let webSearchProblem: string | undefined;
  try {
    const tool = resolveWebSearch(env);
    webSearch =
      tool === undefined
        ? `off (optional; set ${setting.webSearch})`
        : `${tool} (its sign-in is not checked here)`;
  } catch (error) {
    if (!(error instanceof TelegramConfigError)) {
      throw error;
    }
    webSearchProblem = error.message;
  }

  const google = resolveGoogleConfig(env);
  const calendar =
    google.client === undefined
      ? "not configured (optional; see docs/operations/credentials.md)"
      : google.refreshToken === undefined
        ? "not signed in (run './paios assistant google-login')"
        : "configured (the sign-in is not checked here)";

  const synthesis = resolveSynthesisConfig(env);
  const models = await probeLocalModels(synthesis.ollamaHost, fetch);
  const ollamaReachable = models !== undefined;
  const modelPresent = isModelPulled(models, synthesis.model);

  const problems = [
    problem,
    timeZoneProblem,
    mainModelProblem,
    webSearchProblem,
    ollamaReachable
      ? undefined
      : `The local model service at ${synthesis.ollamaHost} is unreachable; run 'ollama serve'.`,
    !ollamaReachable || modelPresent
      ? undefined
      : `The local model ${synthesis.model} is not there; run 'ollama pull ${synthesis.model}'.`,
    ...machine.problems,
  ].filter((text) => text !== undefined);
  const ready = problems.length === 0;
  const summary = [
    // One invalid setting hides the rest, so the others are not judged here.
    ...(tokenMissing
      ? [`Telegram token: missing (set ${setting.telegramBotToken})`]
      : problem === undefined
      ? [
          "Telegram token: configured",
          `Allowlist: ${allowlistCount} chat id(s)`,
          `Owner: ${ownerConfigured ? "configured" : `not configured (set ${setting.telegramOwner}; until then no chat can read terminal notes and indexed files)`}`,
          `Trusted people: ${trustedCount}`,
        ]
      : [`Problem: ${problem}`]),
    timeZone === undefined
      ? `Problem: ${timeZoneProblem ?? ""}`
      : `Time zone: ${timeZone}`,
    mainModel === undefined
      ? `Problem: ${mainModelProblem ?? ""}`
      : `Main model: ${mainModel}${mainModel === "local" ? "" : " (the owner's private chat; its sign-in is not checked here)"}`,
    webSearchProblem === undefined
      ? `Web search: ${webSearch}`
      : `Problem: ${webSearchProblem}`,
    `Google calendar and email: ${calendar}`,
    `Ollama (${synthesis.ollamaHost}): ${ollamaReachable ? "reachable" : "unreachable (run 'ollama serve')"}`,
    `Model ${synthesis.model}: ${modelPresent ? "present" : `not pulled (run 'ollama pull ${synthesis.model}')`}`,
    ...machine.summary,
    ...machine.notices,
    ...machine.problems.map((text) => `Problem: ${text}`),
    `Assistant: ${ready ? "ready" : "not ready"}`,
  ];

  return {
    tokenConfigured,
    allowlistCount,
    ollamaReachable,
    modelPresent,
    ready,
    problems,
    summary,
  };
}
