import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { gunzipSync, zstdDecompressSync } from "node:zlib";

import { isObject } from "./cli-prompt.js";

/** They only write a plan or a question into Codex's own events. */
const harmlessTools = new Set(["update_plan", "request_user_input"]);

function toolLists(request: unknown): unknown[] {
  if (!isObject(request)) {
    return [undefined];
  }
  const { tools = [], input = [] } = request;
  // Some models get their tools as an item of the input.
  const items = Array.isArray(input) ? input.filter(isObject) : [];
  return [tools, ...items.flatMap((item) => ("tools" in item ? [item.tools] : []))];
}

/** Whether a request to the model offers it nothing that acts or reads. */
function offersNothingElse(request: unknown): boolean {
  return toolLists(request).every(
    (tools) =>
      Array.isArray(tools) &&
      tools.every(
        (tool) =>
          isObject(tool) &&
          tool.type === "function" &&
          typeof tool.name === "string" &&
          harmlessTools.has(tool.name),
      ),
  );
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const body = await buffer(request);
  const encoding = request.headers["content-encoding"];
  const text =
    encoding === "zstd"
      ? zstdDecompressSync(body)
      : encoding === "gzip"
        ? gunzipSync(body)
        : body;
  return JSON.parse(text.toString("utf8"));
}

/**
 * Tells which tools a Codex run offers its model, by letting `run` send its
 * request to this process instead of the vendor. `undefined` when no request
 * came.
 */
export async function hasOnlyHarmlessTools(
  run: (origin: string) => Promise<unknown>,
): Promise<boolean | undefined> {
  const verdicts: boolean[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method === "POST" && request.url?.endsWith("/responses") === true) {
        verdicts.push(await readBody(request).then(offersNothingElse, () => false));
      }
      // 426 makes Codex give up its WebSocket and send a plain request.
      const status = request.headers.upgrade === undefined ? 400 : 426;
      response.writeHead(status, { "content-type": "application/json" });
      response.end('{"error":{"type":"invalid_request_error","message":"check"}}');
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
  return verdicts.length === 0 ? undefined : verdicts.every(Boolean);
}
