import type { FetchLike } from "../http-fetch.js";
import type { SynthesisConfig } from "../telegram/config.js";
import type { ClaudeCode } from "./claude-code.js";
import { createClaudeProvider } from "./claude-provider.js";
import { createCodexProvider } from "./codex-provider.js";
import { createOllamaProvider } from "./ollama-provider.js";
import type { AnswerSynthesisProvider } from "./provider.js";
import type { ModelRunner } from "./subprocess.js";

/** Where the reasoning runs. Only `local` keeps chat text on this machine. */
export const mainModels = [
  "local",
  "claude-subscription",
  "codex-subscription",
] as const;

export type MainModel = (typeof mainModels)[number];

export function isMainModel(name: string): name is MainModel {
  return (mainModels as readonly string[]).includes(name);
}

export interface Models {
  /** The setting; it serves the owner's private chat. */
  main: MainModel;
  providers: Readonly<Record<MainModel, AnswerSynthesisProvider>>;
}

/**
 * Which model serves a chat (ADR-0009 §6): what the owner chose for it, else
 * the main model in the owner's private chat and the local one anywhere else.
 * There is no way from a local model that is down to a cloud one.
 */
export function modelForChat(
  main: MainModel,
  chat: { chosen: MainModel | undefined; isOwnersPrivate: boolean },
): MainModel {
  return chat.chosen ?? (chat.isOwnersPrivate ? main : "local");
}

export interface ModelConfig {
  main: MainModel;
  claudeModel: string;
  codexModel: string;
}

export function createModels(options: {
  config: ModelConfig;
  local: SynthesisConfig;
  environment: Readonly<Record<string, string | undefined>>;
  fetch: FetchLike;
  run: ModelRunner;
  /** Shared with everything else that runs Claude Code. */
  claude: ClaudeCode;
}): Models {
  const { config, local, environment, fetch, run, claude } = options;
  return {
    main: config.main,
    providers: {
      local: createOllamaProvider({ config: local, fetch }),
      "claude-subscription": createClaudeProvider({
        model: config.claudeModel,
        claude,
      }),
      "codex-subscription": createCodexProvider({
        model: config.codexModel,
        environment,
        run,
      }),
    },
  };
}
