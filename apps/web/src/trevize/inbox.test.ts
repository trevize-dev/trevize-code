import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";
import type { StateStorage } from "zustand/middleware";

import type { AppInboxItem, AppInboxSourceSnapshot } from "../appExtension/types";
import {
  deriveThreadInboxItems,
  mergeInboxItems,
  THREAD_INBOX_ITEM_PREFIX,
  type InboxThreadShell,
} from "./inbox";
import {
  createLocalInboxDoneStore,
  pruneInboxDoneRecords,
  readExtensionInboxSnapshot,
} from "./inboxDoneStore";

const LOCAL_ENV = EnvironmentId.make("laptop");
const CLOUD_ENV = EnvironmentId.make("trevize-cloud");
const SPACE_ENV = EnvironmentId.make("space-env");
const ACME_PROJECT = ProjectId.make("acme-shop");
const BEACON_PROJECT = ProjectId.make("beacon-site");
const NOW = "2026-12-16T12:00:00.000Z";

function makeShell(
  overrides: Partial<Omit<InboxThreadShell, "id">> & { readonly id: string },
): InboxThreadShell {
  const id = ThreadId.make(overrides.id);
  const environmentId = overrides.environmentId ?? LOCAL_ENV;
  return {
    environmentId,
    id,
    projectId: overrides.projectId ?? ACME_PROJECT,
    title: overrides.title ?? `Thread ${overrides.id}`,
    lineage: overrides.lineage ?? {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    handoff: overrides.handoff ?? null,
    latestRun: overrides.latestRun ?? null,
    runtime: overrides.runtime ?? null,
    latestUserMessageAt: overrides.latestUserMessageAt ?? null,
    hasPendingApprovals: overrides.hasPendingApprovals ?? false,
    hasPendingUserInput: overrides.hasPendingUserInput ?? false,
    pendingUserInputAt: overrides.pendingUserInputAt ?? null,
    pendingSubagentRequest: overrides.pendingSubagentRequest ?? null,
    pendingGuestMessageCount: overrides.pendingGuestMessageCount ?? 0,
    createdAt: overrides.createdAt ?? "2026-12-16T10:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-16T11:00:00.000Z",
    archivedAt: overrides.archivedAt ?? null,
    deletedAt: overrides.deletedAt ?? null,
    settledAt: overrides.settledAt ?? null,
    settledOverride: overrides.settledOverride ?? null,
    snoozedAt: overrides.snoozedAt ?? null,
    snoozedUntil: overrides.snoozedUntil ?? null,
    ...(overrides.source === undefined ? {} : { source: overrides.source }),
  };
}

const projectOwners: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [`${LOCAL_ENV}:${ACME_PROJECT}`, new Set(["acme-id"])],
  [`${CLOUD_ENV}:${BEACON_PROJECT}`, new Set(["beacon-id"])],
]);

describe("deriveThreadInboxItems", () => {
  it("leaves out shared cloud threads that wait on someone else", () => {
    const failed = (id: string, waitingOnUserId?: string | null) =>
      makeShell({
        id,
        environmentId: CLOUD_ENV,
        source: {
          status: "failed",
          pendingRuntimeRequest: null,
          ...(waitingOnUserId === undefined ? {} : { waitingOnUserId }),
        },
      });
    const idsFor = (viewerUserId: string | null) =>
      deriveThreadInboxItems({
        threads: [
          failed("mine", "usr_ada"),
          failed("bens", "usr_ben"),
          failed("nobodys", null),
          failed("older-server"),
        ],
        spaceEnvironmentIds: new Set(),
        delegatedUnderParent: new Set(),
        projectOwners,
        viewerUserId,
        now: NOW,
      }).map((item) => item.threadRef.threadId);

    expect(idsFor("usr_ada")).toEqual(["mine", "older-server"]);
    expect(idsFor(null)).toEqual(["older-server"]);
  });

  it("surfaces pending questions, approvals, subagent requests and failed runs, and clears them when resolved or restarted", () => {
    const questionThread = makeShell({
      id: "t-question",
      hasPendingUserInput: true,
      pendingUserInputAt: "2026-12-16T11:20:00.000Z",
      source: {
        status: "waiting",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-q1"),
          kind: "user_input",
          createdAt: DateTime.makeUnsafe("2026-12-16T11:20:00.000Z"),
        },
      },
    });
    const approvalThread = makeShell({
      id: "t-approval",
      environmentId: CLOUD_ENV,
      projectId: BEACON_PROJECT,
      hasPendingApprovals: true,
      source: {
        status: "waiting",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-a1"),
          kind: "command",
          createdAt: DateTime.makeUnsafe("2026-12-16T11:45:00.000Z"),
        },
      },
    });
    const subagentParent = makeShell({
      id: "t-parent",
      pendingSubagentRequest: "approval",
      updatedAt: "2026-12-16T11:10:00.000Z",
    });
    const subagentChild = makeShell({
      id: "t-child",
      lineage: {
        parentThreadId: ThreadId.make("t-parent"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("t-parent"),
      },
      hasPendingApprovals: true,
      source: {
        status: "waiting",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-sub-1"),
          kind: "command",
          createdAt: DateTime.makeUnsafe("2026-12-16T11:30:00.000Z"),
        },
      },
    });
    const failedThread = makeShell({
      id: "t-failed",
      latestRun: {
        runId: RunId.make("run-1"),
        status: "failed",
        requestedAt: "2026-12-16T11:00:00.000Z",
        startedAt: "2026-12-16T11:01:00.000Z",
        completedAt: "2026-12-16T11:15:00.000Z",
        assistantMessageId: null,
      },
      runtime: {
        status: "failed",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: "boom",
        updatedAt: "2026-12-16T11:15:00.000Z",
      },
    });
    const cloudPersistedFailed = makeShell({
      id: "t-cloud-failed",
      environmentId: CLOUD_ENV,
      projectId: BEACON_PROJECT,
      updatedAt: "2026-12-16T11:12:00.000Z",
      source: {
        status: "failed",
        pendingRuntimeRequest: null,
      },
    });
    const finishedThread = makeShell({
      id: "t-done",
      latestRun: {
        runId: RunId.make("run-ok"),
        status: "completed",
        requestedAt: "2026-12-16T11:00:00.000Z",
        startedAt: "2026-12-16T11:01:00.000Z",
        completedAt: "2026-12-16T11:50:00.000Z",
        assistantMessageId: null,
      },
    });

    const derived = deriveThreadInboxItems({
      threads: [
        questionThread,
        approvalThread,
        subagentParent,
        subagentChild,
        failedThread,
        cloudPersistedFailed,
        finishedThread,
      ],
      spaceEnvironmentIds: new Set([SPACE_ENV]),
      delegatedUnderParent: new Set(),
      projectOwners,
      viewerUserId: "usr_ada",
      now: NOW,
    });

    const merged = mergeInboxItems({
      threadItems: derived,
      extensionSnapshot: null,
      doneRevisions: new Map(),
    });

    // Sorted most recent need first; subagent child is rolled up onto its parent, not duplicated;
    // finished thread does not appear.
    expect(
      merged.items.map((item) => ({
        id: item.id,
        reason: item.reason,
        revision: item.revision,
        workspaceId: item.workspaceId,
        occurredAt: item.occurredAt,
      })),
    ).toEqual([
      {
        id: "thread:trevize-cloud:t-approval",
        reason: "approval",
        revision: "approval:req-a1",
        workspaceId: "beacon-id",
        occurredAt: "2026-12-16T11:45:00.000Z",
      },
      {
        id: "thread:laptop:t-parent",
        reason: "approval",
        revision: "subagent-approval:req-sub-1",
        workspaceId: "acme-id",
        occurredAt: "2026-12-16T11:30:00.000Z",
      },
      {
        id: "thread:laptop:t-question",
        reason: "question",
        revision: "question:req-q1",
        workspaceId: "acme-id",
        occurredAt: "2026-12-16T11:20:00.000Z",
      },
      {
        id: "thread:laptop:t-failed",
        reason: "failed",
        revision: "failed:run-1",
        workspaceId: "acme-id",
        occurredAt: "2026-12-16T11:15:00.000Z",
      },
      {
        id: "thread:trevize-cloud:t-cloud-failed",
        reason: "failed",
        revision: "failed:2026-12-16T11:12:00.000Z",
        workspaceId: "beacon-id",
        occurredAt: "2026-12-16T11:12:00.000Z",
      },
    ]);

    // Clearing: resolved question and restarted failed run leave the Inbox.
    const cleared = deriveThreadInboxItems({
      threads: [
        {
          ...questionThread,
          hasPendingUserInput: false,
          source: { status: "running", pendingRuntimeRequest: null },
        },
        {
          ...failedThread,
          runtime: {
            ...failedThread.runtime!,
            status: "running",
            activeRunId: RunId.make("run-2"),
          },
        },
      ],
      spaceEnvironmentIds: new Set(),
      delegatedUnderParent: new Set(),
      projectOwners,
      viewerUserId: "usr_ada",
      now: NOW,
    });
    expect(cleared).toEqual([]);
  });

  it("excludes archived, deleted, settled, snoozed, and Space threads", () => {
    const baseQuestion = {
      hasPendingUserInput: true,
      pendingUserInputAt: "2026-12-16T11:00:00.000Z",
      source: {
        status: "waiting" as const,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("req-1"),
          kind: "user_input" as const,
          createdAt: DateTime.makeUnsafe("2026-12-16T11:00:00.000Z"),
        },
      },
    };
    const items = deriveThreadInboxItems({
      threads: [
        makeShell({ id: "archived", ...baseQuestion, archivedAt: "2026-12-16T11:30:00.000Z" }),
        makeShell({ id: "deleted", ...baseQuestion, deletedAt: "2026-12-16T11:30:00.000Z" }),
        makeShell({ id: "settled", ...baseQuestion, settledOverride: "settled" }),
        makeShell({
          id: "snoozed",
          ...baseQuestion,
          snoozedAt: "2026-12-16T11:05:00.000Z",
          snoozedUntil: "2026-12-16T15:00:00.000Z",
        }),
        makeShell({ id: "space-agent", environmentId: SPACE_ENV, ...baseQuestion }),
      ],
      spaceEnvironmentIds: new Set([SPACE_ENV]),
      delegatedUnderParent: new Set(),
      projectOwners,
      viewerUserId: "usr_ada",
      now: NOW,
    });
    expect(items).toEqual([]);
  });
});

describe("mark as done, revisioning, and pruning", () => {
  it("hides a done revision and brings the thread back when a new question arrives", () => {
    const storageData = new Map<string, string>();
    const storage: StateStorage = {
      getItem: (key) => storageData.get(key) ?? null,
      setItem: (key, value) => {
        storageData.set(key, value);
      },
      removeItem: (key) => {
        storageData.delete(key);
      },
    };
    const store = createLocalInboxDoneStore({ name: "test-inbox-done", storage });
    const registry = AtomRegistry.make();
    try {
      const q1 = deriveThreadInboxItems({
        threads: [
          makeShell({
            id: "t1",
            hasPendingUserInput: true,
            pendingUserInputAt: "2026-12-16T11:00:00.000Z",
            source: {
              status: "waiting",
              pendingRuntimeRequest: {
                id: RuntimeRequestId.make("req-1"),
                kind: "user_input",
                createdAt: DateTime.makeUnsafe("2026-12-16T11:00:00.000Z"),
              },
            },
          }),
        ],
        spaceEnvironmentIds: new Set(),
        delegatedUnderParent: new Set(),
        projectOwners,
        viewerUserId: "usr_ada",
        now: NOW,
      });

      store.markDone({ id: q1[0]!.id, revision: q1[0]!.revision });
      const hidden = mergeInboxItems({
        threadItems: q1,
        extensionSnapshot: null,
        doneRevisions: registry.get(store.doneRevisionsAtom),
      });
      expect(hidden.items).toEqual([]);

      // New question on the same thread gets a new revision and reappears.
      const q2 = deriveThreadInboxItems({
        threads: [
          makeShell({
            id: "t1",
            hasPendingUserInput: true,
            pendingUserInputAt: "2026-12-16T11:30:00.000Z",
            source: {
              status: "waiting",
              pendingRuntimeRequest: {
                id: RuntimeRequestId.make("req-2"),
                kind: "user_input",
                createdAt: DateTime.makeUnsafe("2026-12-16T11:30:00.000Z"),
              },
            },
          }),
        ],
        spaceEnvironmentIds: new Set(),
        delegatedUnderParent: new Set(),
        projectOwners,
        viewerUserId: "usr_ada",
        now: NOW,
      });
      const returned = mergeInboxItems({
        threadItems: q2,
        extensionSnapshot: null,
        doneRevisions: registry.get(store.doneRevisionsAtom),
      });
      expect(returned.items.map((item) => item.revision)).toEqual(["question:req-2"]);

      // Pruning drops the stale req-1 record because openItems only has req-2.
      store.prune(returned.openRecords);
      expect(registry.get(store.doneRevisionsAtom).size).toBe(0);
    } finally {
      registry.dispose();
    }
  });

  it("preserves records whose source is not ready when pruning", () => {
    const done = new Map([
      [`${THREAD_INBOX_ITEM_PREFIX}laptop:t1`, "question:req-1"],
      ["review:rev-1", "v1"],
    ]);
    const pruned = pruneInboxDoneRecords(done, [], (id) => id.startsWith(THREAD_INBOX_ITEM_PREFIX));
    expect([...pruned.entries()]).toEqual([["review:rev-1", "v1"]]);
  });
});

describe("extension inbox source merging", () => {
  it("merges platform items and keeps derived items when the extension source is loading, failing, or throws", () => {
    const threadItems = deriveThreadInboxItems({
      threads: [
        makeShell({
          id: "t-local",
          hasPendingUserInput: true,
          pendingUserInputAt: "2026-12-16T11:20:00.000Z",
        }),
      ],
      spaceEnvironmentIds: new Set(),
      delegatedUnderParent: new Set(),
      projectOwners,
      viewerUserId: "usr_ada",
      now: NOW,
    });
    const reviewItem: AppInboxItem = {
      id: "review:42",
      revision: "rev-3",
      reason: "review",
      title: "Fix mobile checkout button",
      projectName: "Shop",
      workspaceId: "acme-id",
      occurredAt: "2026-12-16T11:55:00.000Z",
      open: () => {},
    };

    const ready = mergeInboxItems({
      threadItems,
      extensionSnapshot: { status: "ready", items: [reviewItem] },
      doneRevisions: new Map(),
    });
    expect(ready.items.map((item) => item.id)).toEqual(["review:42", "thread:laptop:t-local"]);

    const loading = mergeInboxItems({
      threadItems,
      extensionSnapshot: { status: "loading" },
      doneRevisions: new Map(),
    });
    expect(loading.items.map((item) => item.id)).toEqual(["thread:laptop:t-local"]);
    expect(loading.extensionLoading).toBe(true);

    const throwingAtom = Atom.make<AppInboxSourceSnapshot>(() => {
      throw new Error("platform unavailable");
    });
    const registry = AtomRegistry.make();
    try {
      const snapshot = readExtensionInboxSnapshot({ itemsAtom: throwingAtom }, (atom) =>
        registry.get(atom),
      );
      const failed = mergeInboxItems({
        threadItems,
        extensionSnapshot: snapshot,
        doneRevisions: new Map(),
      });
      expect(failed.extensionError).toBe(true);
      expect(failed.items.map((item) => item.id)).toEqual(["thread:laptop:t-local"]);
    } finally {
      registry.dispose();
    }
  });
});
