import type { People } from "../people/people.js";
import type { MessagingProvider, Workspace } from "../telegram/messaging.js";
import { authorName, type Citation } from "../telegram/sources.js";
import { localDate } from "../time-zone.js";
import type { ProfileEntry, ProfileStore } from "./entries.js";

/**
 * Where profiles may be used (ADR-0009 §9): only in a chat in which everybody
 * is trusted at this moment. A bot cannot list the members of a group, but it
 * can count them, and a silent guest is counted too.
 */

export interface TrustDeps {
  people: Pick<People, "trusted">;
  provider: Pick<MessagingProvider, "memberCount" | "isMember">;
}

/** False whenever it cannot be told. Not to be kept: a guest may join. */
export async function isTrustedChat(
  workspace: Workspace,
  { people, provider }: TrustDeps,
): Promise<boolean> {
  const trusted = people.trusted();
  // A private chat has the id of the one person in it.
  if (trusted.some(({ id }) => id === workspace.chatId)) {
    return true;
  }
  try {
    const present = await Promise.all(
      trusted.map(({ id }) =>
        provider.isMember(workspace, id).catch(() => false),
      ),
    );
    // Counted last, so that a guest who joins meanwhile is in the count.
    const count = await provider.memberCount(workspace);
    const confirmed = present.filter(Boolean).length;
    return confirmed > 0 && count === confirmed + 1;
  } catch {
    return false;
  }
}

/** A profile entry with the name of the person it is about. */
export interface Preference extends ProfileEntry {
  person: string;
}

/** Whether an entry was learned in this very chat. */
export function isFrom(entry: ProfileEntry, workspace: Workspace): boolean {
  return (
    entry.channel === workspace.channel &&
    entry.chatId === workspace.chatId &&
    entry.threadId === (workspace.threadId ?? "")
  );
}

/** How a reply in this chat names the message of an entry. */
export function toProfileCitation(
  entry: ProfileEntry,
  workspace: Workspace,
  timeZone: string,
): Citation {
  return {
    recordId: entry.recordId,
    sourceReference: `message:${entry.recordId}`,
    title: null,
    fromChat: true,
    ...(isFrom(entry, workspace) ? {} : { elsewhere: true }),
    author: authorName(entry.authorName),
    date: localDate(entry.sentAt, timeZone),
  };
}

/**
 * What an answer in this chat may take into account about the trusted people.
 * No profile is read in a chat that is not trusted. The owner chose a model for
 * the words of one chat, so a model outside this machine gets no others.
 */
export async function readPreferences(
  chat: { workspace: Workspace; isLocal: boolean },
  deps: TrustDeps & { profiles: Pick<ProfileStore, "read"> },
): Promise<Preference[]> {
  if (!(await isTrustedChat(chat.workspace, deps))) {
    return [];
  }
  return deps.people.trusted().flatMap(({ id, name }) =>
    deps.profiles
      .read(id, chat.workspace)
      .filter((entry) => chat.isLocal || isFrom(entry, chat.workspace))
      .map((entry) => ({ ...entry, person: name })),
  );
}
