/**
 * The environment of PAIOS (ADR-0009 §12). This is the only file that names a
 * variable, so the reference in `.env.example` and `HOW_TO_USE.md` can be
 * checked against it. Every other file takes the name from here.
 */

export type Environment = Readonly<Record<string, string | undefined>>;

/** What the owner sets, in the settings file or in the terminal. */
export const setting = {
  telegramBotToken: "TELEGRAM_BOT_TOKEN",
  telegramAllowlist: "TELEGRAM_ALLOWED_CHAT_IDS",
  telegramOwner: "TELEGRAM_OWNER_ID",
  telegramTrusted: "TELEGRAM_TRUSTED_PEOPLE",
  timeZone: "PAIOS_TIME_ZONE",
  ollamaHost: "OLLAMA_HOST",
  synthesisModel: "PAIOS_SYNTHESIS_MODEL",
  mainModel: "PAIOS_MAIN_MODEL",
  claudeModel: "PAIOS_CLAUDE_MODEL",
  codexModel: "PAIOS_CODEX_MODEL",
  webSearch: "PAIOS_WEB_SEARCH",
  googleClientId: "GOOGLE_CLIENT_ID",
  googleClientSecret: "GOOGLE_CLIENT_SECRET",
  googleRefreshToken: "GOOGLE_REFRESH_TOKEN",
  dataRoot: "PAIOS_DATA_ROOT",
  ffmpegPath: "PAIOS_FFMPEG_PATH",
  whisperCliPath: "PAIOS_WHISPER_CLI_PATH",
  whisperModelPath: "PAIOS_WHISPER_MODEL_PATH",
} as const;

/** What belongs to the system or to other programs, and PAIOS uses itself. */
export const systemVariable = {
  path: "PATH",
  home: "HOME",
  /** Node.js reads it when it starts, so no settings file can supply it. */
  extraCertificates: "NODE_EXTRA_CA_CERTS",
} as const;

const claudeSignIn = "CLAUDE_CODE_OAUTH_TOKEN";

/** What a login gives to every program; `LC_*` belongs here too. */
const suppliedByLogin: readonly string[] = [
  systemVariable.path,
  systemVariable.home,
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TZ",
  "LANG",
  "LC_*",
];

/** What the command line tool of a subscription may know; PAIOS hands it on. */
export const passedOnVariables: readonly string[] = [
  ...suppliedByLogin,
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  systemVariable.extraCertificates,
  // Where the owner's sign-in to the subscription is.
  "CLAUDE_CONFIG_DIR",
  claudeSignIn,
  "CODEX_HOME",
];

/** Variables whose values must never be shown, logged, or written elsewhere. */
export const secretSettings: readonly string[] = [
  setting.telegramBotToken,
  setting.googleClientSecret,
  setting.googleRefreshToken,
  claudeSignIn,
];

/** The secrets this environment holds, for whoever must keep them out. */
export function secretValues(environment: Environment): string[] {
  return secretSettings
    .map((name) => environment[name]?.trim() ?? "")
    .filter((value) => value !== "");
}

/** Proxies are also written in small letters. */
function isListed(names: readonly string[], name: string): boolean {
  return (
    names.includes(name.toUpperCase()) ||
    (names.includes("LC_*") && name.startsWith("LC_"))
  );
}

/**
 * What another program may know of this environment. A list of what is allowed:
 * an API key would be billed instead of the subscription, and the rest is
 * PAIOS's own.
 */
export function passedOn(environment: Environment): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && isListed(passedOnVariables, name)) {
      kept[name] = value;
    }
  }
  return kept;
}

/**
 * The names of variables that matter to PAIOS and that the terminal has but
 * the settings file does not. A program started without a terminal misses them.
 */
export function onlyInTerminal(
  terminal: Environment,
  file: Environment,
): string[] {
  const settings: readonly string[] = Object.values(setting);
  return Object.entries(terminal)
    .filter(
      ([name, value]) =>
        (settings.includes(name) || isListed(passedOnVariables, name)) &&
        !isListed(suppliedByLogin, name) &&
        name !== systemVariable.extraCertificates &&
        (value ?? "").trim() !== "" &&
        file[name] === undefined,
    )
    .map(([name]) => name);
}
