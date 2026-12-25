/**
 * The log of the running assistant (ADR-0009 §12): one JSON object per line.
 * It carries ids and outcomes, never the text of a message.
 */
export interface LogEvent {
  event: string;
  outcome: string;
  workspace?: string;
  recordId?: string;
  /** Why something failed, in fixed words of the program or a library. */
  reason?: string;
}

export type Log = (event: LogEvent) => void;

const redacted = "[redacted]";
const botToken = /\d{6,}:[A-Za-z0-9_-]{30,}/g;

export function createLogger(options: {
  write: (line: string) => void;
  /** Values that must never appear, whatever field they are in. */
  secrets?: readonly string[];
  now?: () => Date;
}): Log {
  const secrets = (options.secrets ?? []).filter((secret) => secret.length > 0);
  const redact = (value: string): string =>
    secrets
      .reduce((text, secret) => text.replaceAll(secret, redacted), value)
      .replace(botToken, redacted);
  const now = options.now ?? (() => new Date());

  return ({ event, workspace, outcome, recordId, reason }) => {
    // Named one by one, so that a field added by a caller stays out.
    const fields = { event, workspace, outcome, recordId, reason };
    const known = Object.entries(fields).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    const line = Object.fromEntries([
      ["time", now().toISOString()],
      ...known.map(([name, value]) => [name, redact(value)]),
    ]) as Record<string, string>;
    options.write(`${JSON.stringify(line)}\n`);
  };
}
