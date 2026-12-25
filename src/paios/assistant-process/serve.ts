import { join } from "node:path";

import { briefNotice } from "../brief/morning-brief.js";
import { type CliContext, type CliIo, resolvedFetch } from "../cli-context.js";
import { createGoogleAuth } from "../google/auth.js";
import { createGoogleCalendar } from "../google/calendar.js";
import { createGmail } from "../google/gmail.js";
import { collectAudioDiagnostics } from "../knowledge/audio-diagnostics.js";
import { createChatMemory } from "../knowledge/chat-memory.js";
import { resolveAudioToolConfiguration } from "../knowledge/config.js";
import { isStorageFailure } from "../knowledge/storage-failure.js";
import {
  createWorkerTranscription,
  type Transcription,
} from "../knowledge/transcription.js";
import { createLogger } from "../logging.js";
import { createPeople } from "../people/people.js";
import { secretValues, setting } from "../settings.js";
import { createClaudeCode } from "../synthesis/claude-code.js";
import { createModels } from "../synthesis/select.js";
import { runModel } from "../synthesis/subprocess.js";
import {
  type AssistantDeps,
  modelOf,
  runAssistant,
} from "../telegram/assistant.js";
import {
  type ChatRegistry,
  createChatRegistry,
} from "../telegram/chat-registry.js";
import {
  resolveGoogleConfig,
  resolveModelConfig,
  resolveSynthesisConfig,
  resolveTelegramConfig,
  resolveTimeZone,
  resolveWebSearch,
  TelegramConfigError,
} from "../telegram/config.js";
import { createFileCursorStore } from "../telegram/cursor-store.js";
import { createDialogueStore } from "../telegram/dialogue.js";
import { DeliveryError } from "../telegram/messaging.js";
import { createTelegramProvider } from "../telegram/telegram-provider.js";
import { createClaudeWebSearch } from "../web/claude-web-search.js";
import { assistantDataRoot } from "./checks.js";
import { claimInstance } from "./instance.js";
import { makeRoomInOwnLog } from "./log-file.js";

function transcriptionIfReady(
  root: string,
  context: CliContext,
  dataRoot: string,
): Transcription | undefined {
  const configuration = resolveAudioToolConfiguration(
    root,
    context.environment,
  );
  const diagnostics = collectAudioDiagnostics(configuration);
  if (
    !diagnostics.ready ||
    diagnostics.whisperCli.version === null ||
    configuration.whisperModelPath === null
  ) {
    return undefined;
  }
  const temporaryRoot = join(dataRoot, "temporary");
  return createWorkerTranscription(dataRoot, {
    normalizer: {
      ffmpegCommand: configuration.ffmpeg.command,
      temporaryRoot,
    },
    transcriber: {
      whisperCommand: configuration.whisperCli.command,
      whisperVersion: diagnostics.whisperCli.version,
      modelPath: configuration.whisperModelPath,
      temporaryRoot,
    },
  });
}

/** Says when the owner's private chat leaves this machine; one line or none. */
function modelNotice(
  ownerId: string | undefined,
  deps: Pick<AssistantDeps, "models" | "chats" | "people">,
): string {
  if (ownerId === undefined) {
    const { main } = deps.models;
    return main === "local"
      ? ""
      : `The main model ${main} serves nobody: it is for the owner's private chat.\n`;
  }
  try {
    const model = modelOf({ channel: "telegram", chatId: ownerId }, deps);
    return model === "local"
      ? ""
      : `The owner's private chat is served by ${model}: its questions and the stored text needed to answer them leave this machine. ${briefNotice}\n`;
  } catch (error) {
    if (!isStorageFailure(error)) {
      throw error;
    }
    return "The store cannot be read now, so it is not known which model serves the owner's private chat. Send /model there to see it.\n";
  }
}

/** The registry, which also says when the owner has chosen a model for a chat. */
function withModelChanges(
  chats: ChatRegistry,
  changed: () => void,
): ChatRegistry {
  return {
    ...chats,
    chooseModel(...choice) {
      chats.chooseModel(...choice);
      changed();
    },
  };
}

/** Is the assistant, in this process, until it is told to stop. */
export async function serveAssistant(
  root: string,
  io: CliIo,
  context: CliContext,
): Promise<number> {
  let telegramConfig;
  let timeZone;
  let modelConfig;
  let webSearch;
  try {
    telegramConfig = resolveTelegramConfig(context.environment);
    timeZone = resolveTimeZone(context.environment);
    modelConfig = resolveModelConfig(context.environment);
    webSearch = resolveWebSearch(context.environment);
  } catch (error) {
    if (error instanceof TelegramConfigError) {
      io.stderr(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
  const synthesisConfig = resolveSynthesisConfig(context.environment);
  const dataRoot = assistantDataRoot(root, context.environment);
  const instance = claimInstance(dataRoot);
  if (instance === undefined) {
    io.stderr("The assistant is already running.\n");
    return 1;
  }
  try {
    makeRoomInOwnLog(dataRoot);
    const fetchImpl = resolvedFetch(context);
    const google = resolveGoogleConfig(context.environment);
    const auth =
      google.client === undefined || google.refreshToken === undefined
        ? undefined
        : createGoogleAuth({
            credentials: { ...google.client, refreshToken: google.refreshToken },
            fetch: fetchImpl,
          });
    const transcription = transcriptionIfReady(root, context, dataRoot);
    const run = context.runModel ?? runModel;
    const claude = createClaudeCode({ environment: context.environment, run });
    const deps: AssistantDeps = {
      dataRoot,
      tempRoot: join(dataRoot, "temporary"),
      provider: createTelegramProvider({
        // With an owner the chat registry decides who is heard. Without one
        // the list alone does, before anything reaches the assistant.
        config:
          telegramConfig.ownerId === undefined
            ? telegramConfig
            : { botToken: telegramConfig.botToken },
        cursorStore: createFileCursorStore(dataRoot),
        fetch: fetchImpl,
      }),
      memory: createChatMemory(dataRoot),
      chats: withModelChanges(
        createChatRegistry(dataRoot, telegramConfig.allowedChatIds),
        () => {
          instance.tellOfModel(modelNotice(telegramConfig.ownerId, deps));
        },
      ),
      people: createPeople(dataRoot, telegramConfig),
      models: createModels({
        config: modelConfig,
        local: synthesisConfig,
        environment: context.environment,
        fetch: fetchImpl,
        run,
        claude,
      }),
      ...(webSearch === undefined
        ? {}
        : {
            web: createClaudeWebSearch({
              model: modelConfig.claudeModel,
              claude,
            }),
          }),
      dialogue: createDialogueStore(),
      timeZone,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
      ...(transcription === undefined ? {} : { transcription }),
      ...(auth === undefined
        ? {}
        : {
            calendar: createGoogleCalendar({ auth, fetch: fetchImpl }),
            email: createGmail({ auth, fetch: fetchImpl }),
          }),
      health: instance.report,
      log: createLogger({
        write: io.stdout,
        secrets: secretValues(context.environment),
      }),
    };
    io.stdout(
      `PAIOS Telegram assistant serving ${telegramConfig.allowedChatIds.size} listed chat(s)${telegramConfig.ownerId === undefined ? "" : ", the owner's private chat, and every chat the owner adds it to,"} with the local model ${synthesisConfig.model} (grounded mode default; /assist for open conversation).\n`,
    );
    if (telegramConfig.ownerId === undefined) {
      io.stdout(
        `${setting.telegramOwner} is not set: no chat can read notes from the terminal or indexed files.\n`,
      );
    }
    const notice = modelNotice(telegramConfig.ownerId, deps);
    io.stdout(notice);
    instance.tellOfModel(notice);
    if (webSearch !== undefined) {
      io.stdout(
        `Web search is on: the words of a person who asks for it leave this machine through ${webSearch}.\n`,
      );
    }
    context.signal?.addEventListener("abort", () => {
      io.stdout(
        "Stopping after the work in hand. Stop again to end at once; what is left is done at the next start.\n",
      );
    });
    await runAssistant(deps);
    return 0;
  } catch (error) {
    if (error instanceof DeliveryError) {
      io.stderr(`${error.message}\n`);
      return 1;
    }
    throw error;
  } finally {
    instance.release();
  }
}
