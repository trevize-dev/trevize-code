import type { TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import type { MessageId } from "@t3tools/contracts";
import { create } from "zustand";

import { newMessageId } from "~/lib/utils";

export type SpaceBootMessageStatus =
  | "sending"
  | "queued-server"
  | "queued-client"
  | "delivered"
  | "failed";

export interface SpaceBootMessage {
  readonly id: MessageId;
  readonly text: string;
  readonly createdAt: string;
  readonly status: SpaceBootMessageStatus;
  readonly error?: string;
}

export interface SpaceBootEntry {
  readonly messages: ReadonlyArray<SpaceBootMessage>;
  readonly stageStartedAt: Partial<Record<TrevizeSpaces.SpaceBootStage, string>>;
}

const EMPTY_BOOT_ENTRY: SpaceBootEntry = {
  messages: [],
  stageStartedAt: {},
};

interface SpaceBootStoreState {
  readonly entries: Readonly<Record<string, SpaceBootEntry>>;
}

const useSpaceBootStore = create<SpaceBootStoreState>(() => ({ entries: {} }));

const updateEntry = (spaceId: string, updater: (entry: SpaceBootEntry) => SpaceBootEntry) =>
  useSpaceBootStore.setState((state) => {
    const current = state.entries[spaceId] ?? EMPTY_BOOT_ENTRY;
    return { entries: { ...state.entries, [spaceId]: updater(current) } };
  });

export function useSpaceBoot(spaceId: string): SpaceBootEntry {
  return useSpaceBootStore((state) => state.entries[spaceId] ?? EMPTY_BOOT_ENTRY);
}

/** Records the first timestamp seen for `stage` so `Elapsed` ticks steadily. */
export function recordSpaceBootStage(
  spaceId: string,
  stage: TrevizeSpaces.SpaceBootStage,
  startedAt: string | null,
): void {
  const existing = useSpaceBootStore.getState().entries[spaceId]?.stageStartedAt[stage];
  if (existing !== undefined) return;
  const timestamp = startedAt ?? new Date().toISOString();
  updateEntry(spaceId, (entry) => ({
    ...entry,
    stageStartedAt: { ...entry.stageStartedAt, [stage]: timestamp },
  }));
}

/** Appends an optimistic user message typed while the space boots. */
export function addSpaceBootMessage(spaceId: string, text: string): MessageId {
  const id = newMessageId();
  const createdAt = new Date().toISOString();
  updateEntry(spaceId, (entry) => ({
    ...entry,
    messages: [...entry.messages, { id, text, createdAt, status: "sending" }],
  }));
  return id;
}

export function updateSpaceBootMessage(
  spaceId: string,
  id: MessageId,
  patch: { readonly status: SpaceBootMessageStatus; readonly error?: string },
): void {
  updateEntry(spaceId, (entry) => ({
    ...entry,
    messages: entry.messages.map((message) =>
      message.id === id ? { ...message, ...patch } : message,
    ),
  }));
}

/**
 * Claims messages that still need client-side delivery once the orchestrator
 * thread connects (e.g. against older servers without `/first-message`).
 */
export function takeClientQueuedSpaceMessages(spaceId: string): ReadonlyArray<SpaceBootMessage> {
  const current = useSpaceBootStore.getState().entries[spaceId];
  if (!current) return [];
  const queued = current.messages.filter((message) => message.status === "queued-client");
  if (queued.length === 0) return [];
  const queuedIds = new Set(queued.map((message) => message.id));
  updateEntry(spaceId, (entry) => ({
    ...entry,
    messages: entry.messages.map((message) =>
      queuedIds.has(message.id) ? { ...message, status: "sending" } : message,
    ),
  }));
  return queued;
}

/** Clears optimistic boot state once the live orchestrator chat takes over. */
export function clearSpaceBoot(spaceId: string): void {
  const state = useSpaceBootStore.getState();
  if (state.entries[spaceId] === undefined) return;
  const { [spaceId]: _removed, ...rest } = state.entries;
  useSpaceBootStore.setState({ entries: rest });
}
