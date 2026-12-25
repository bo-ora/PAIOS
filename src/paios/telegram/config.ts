import {
  isMainModel,
  mainModels,
  type ModelConfig,
} from "../synthesis/select.js";
import type { GoogleClient } from "../google/auth.js";
import { type Environment, setting } from "../settings.js";
import { isTimeZone, systemTimeZone } from "../time-zone.js";

/** Phase 2 configuration resolution (ADR-0005, ADR-0006). */

export class TelegramConfigError extends Error {}

export interface TelegramConfig {
  botToken: string;
  /** Chats active without the owner adding the bot; may be empty. */
  allowedChatIds: ReadonlySet<string>;
  /** The owner's numeric user id; also the id of their private chat. */
  ownerId?: string;
  /** User id by lower-case alias, in the order of the settings. */
  trustedPeople: ReadonlyMap<string, string>;
}

export interface SynthesisConfig {
  ollamaHost: string;
  model: string;
}

export const defaultOllamaHost = "http://127.0.0.1:11434";
export const defaultSynthesisModel = "llama3.1:8b";

/**
 * Models that the subscription includes. Others, such as Fable or a one million
 * token window, may be billed as paid usage credits.
 */
const claudeModelPattern = /^(claude-)?(sonnet|opus|haiku)(-[a-z0-9.-]+)?$/;
const codexModelPattern = /^[a-z0-9][a-z0-9.-]*$/;

const userIdPattern = /^[1-9][0-9]*$/;
const aliasPattern = /^[\p{L}\p{M}\p{N}_-]+$/u;
/** What the bot calls people who have no alias. */
const reservedAliases = new Set(["owner", "guest"]);

/** Reads `alias:user_id` pairs. The error repeats no name and no id. */
function parseTrustedPeople(
  written: string | undefined,
  ownerId: string,
): ReadonlyMap<string, string> {
  const people = new Map<string, string>();
  for (const entry of (written ?? "").split(",")) {
    if (entry.trim().length === 0) {
      continue;
    }
    const [alias = "", id = "", ...rest] = entry
      .split(":")
      .map((part) => part.trim().toLowerCase());
    if (
      rest.length > 0 ||
      !aliasPattern.test(alias) ||
      reservedAliases.has(alias) ||
      people.has(alias) ||
      !userIdPattern.test(id) ||
      id === ownerId
    ) {
      throw new TelegramConfigError(
        `${setting.telegramTrusted} must list people as alias:user_id, for example wife:222. ` +
          "Each alias is one word, used once, and not 'owner' or 'guest'; the owner is not listed.",
      );
    }
    people.set(alias, id);
  }
  return people;
}

export function resolveTelegramConfig(env: Environment): TelegramConfig {
  const botToken = env[setting.telegramBotToken]?.trim();
  if (botToken === undefined || botToken.length === 0) {
    throw new TelegramConfigError(
      `${setting.telegramBotToken} is not set; add it to .local/secrets.env.`,
    );
  }
  const allowedChatIds = new Set(
    (env[setting.telegramAllowlist] ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
  );
  const ownerId = env[setting.telegramOwner]?.trim() ?? "";
  if (allowedChatIds.size === 0 && ownerId.length === 0) {
    throw new TelegramConfigError(
      `Set ${setting.telegramOwner}, or list at least one chat id in ${setting.telegramAllowlist}.`,
    );
  }
  // Group ids are negative. A group here would open the owner library to it.
  if (ownerId.length > 0 && !userIdPattern.test(ownerId)) {
    throw new TelegramConfigError(
      `${setting.telegramOwner} must be one numeric Telegram user id.`,
    );
  }
  return {
    botToken,
    allowedChatIds,
    trustedPeople: parseTrustedPeople(env[setting.telegramTrusted], ownerId),
    ...(ownerId.length === 0 ? {} : { ownerId }),
  };
}

/** The zone that decides what "today" is; the system zone unless set. */
export function resolveTimeZone(env: Environment): string {
  const name = env[setting.timeZone]?.trim() ?? "";
  if (name.length === 0) {
    return systemTimeZone();
  }
  if (!isTimeZone(name)) {
    throw new TelegramConfigError(
      `${setting.timeZone} must be a time zone name such as Europe/Kyiv.`,
    );
  }
  return name;
}

export function resolveSynthesisConfig(env: Environment): SynthesisConfig {
  const ollamaHost = env[setting.ollamaHost]?.trim();
  const model = env[setting.synthesisModel]?.trim();
  return {
    ollamaHost:
      ollamaHost === undefined || ollamaHost.length === 0
        ? defaultOllamaHost
        : ollamaHost,
    model: model === undefined || model.length === 0 ? defaultSynthesisModel : model,
  };
}

/** The main model and the model names the subscriptions are asked for. */
export function resolveModelConfig(env: Environment): ModelConfig {
  const orDefault = (written: string | undefined, byDefault: string): string => {
    const value = written?.trim() ?? "";
    return value.length === 0 ? byDefault : value;
  };
  const main = orDefault(env[setting.mainModel], "local");
  if (!isMainModel(main)) {
    throw new TelegramConfigError(
      `${setting.mainModel} must be one of: ${mainModels.join(", ")}.`,
    );
  }
  const claudeModel = orDefault(env[setting.claudeModel], "sonnet");
  if (!claudeModelPattern.test(claudeModel)) {
    throw new TelegramConfigError(
      `${setting.claudeModel} must be sonnet, opus, haiku, or the full name of such a model.`,
    );
  }
  const codexModel = orDefault(env[setting.codexModel], "gpt-5.5");
  if (!codexModelPattern.test(codexModel)) {
    throw new TelegramConfigError(
      `${setting.codexModel} must be the name of a model, for example gpt-5.5.`,
    );
  }
  return { main, claudeModel, codexModel };
}

/** Which tool searches the web; undefined, and so off, until the owner sets it. */
export function resolveWebSearch(
  env: Environment,
): "claude-subscription" | undefined {
  const name = env[setting.webSearch]?.trim() ?? "";
  if (name === "" || name === "claude-subscription") {
    return name === "" ? undefined : name;
  }
  throw new TelegramConfigError(
    name === "codex-subscription"
      ? `${setting.webSearch} cannot be codex-subscription: Codex does not report the addresses of the pages it finds. Use claude-subscription, or leave it empty.`
      : `${setting.webSearch} must be claude-subscription, or empty to keep web search off.`,
  );
}

export interface GoogleConfig {
  /** Absent until both the id and the secret are set. */
  client?: GoogleClient;
  /** Written by `./paios assistant google-login`. */
  refreshToken?: string;
}

/** The Google sign-in. All of it is optional: without it there is no calendar and no email. */
export function resolveGoogleConfig(env: Environment): GoogleConfig {
  const clientId = env[setting.googleClientId]?.trim() ?? "";
  const clientSecret = env[setting.googleClientSecret]?.trim() ?? "";
  const refreshToken = env[setting.googleRefreshToken]?.trim() ?? "";
  return {
    ...(clientId === "" || clientSecret === ""
      ? {}
      : { client: { clientId, clientSecret } }),
    ...(refreshToken === "" ? {} : { refreshToken }),
  };
}
