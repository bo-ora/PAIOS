/** The settings name the Bot API of a test is found under. */
export const loopbackBotApi = "LOOPBACK_BOT_API";
/** The settings name of what stands in for the model service at its usual address. */
export const loopbackOllama = "LOOPBACK_OLLAMA";

const services: Readonly<Record<string, string>> = {
  "https://api.telegram.org": loopbackBotApi,
  "http://127.0.0.1:11434": loopbackOllama,
};

/** Reaches the servers of a test in place of the real services, and nothing else. */
export function loopbackFetch(
  url: string | URL,
  init?: RequestInit,
): Promise<Response> {
  const { origin, href } = new URL(url);
  const place = process.env[services[origin] ?? ""];
  const target =
    place === undefined ? href : `${place}${href.slice(origin.length)}`;
  const { hostname, port } = new URL(target);
  // The usual port may be that of the real model service of this machine.
  if (hostname !== "127.0.0.1" || port === "11434") {
    throw new Error("A test asked for something outside of this machine.");
  }
  return realFetch(target, init);
}

const realFetch = globalThis.fetch;
