import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type {
  AppHostContext,
  AppInboxItem,
  AppInboxItemReason,
  AppInboxSourceSnapshot,
} from "../appExtension/types";

export const THREAD_INBOX_ITEM_PREFIX = "thread:";

export type DerivedInboxReason = "approval" | "question" | "failed";

export type InboxThreadShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "lineage"
  | "handoff"
  | "latestRun"
  | "runtime"
  | "latestUserMessageAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingUserInputAt"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "createdAt"
  | "updatedAt"
  | "archivedAt"
  | "deletedAt"
  | "settledAt"
  | "settledOverride"
  | "snoozedAt"
  | "snoozedUntil"
> & {
  readonly source?: Pick<
    EnvironmentThreadShell["source"],
    "pendingRuntimeRequest" | "status" | "waitingOnUserId"
  >;
};

export interface InboxDoneRecord {
  readonly id: string;
  readonly revision: string;
}

export interface DerivedThreadInboxItem {
  readonly kind: "thread";
  readonly id: string;
  readonly revision: string;
  readonly reason: DerivedInboxReason;
  readonly title: string;
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly projectKey: string;
  readonly workspaceId: string | null;
  readonly occurredAt: string;
}

export interface ExtensionInboxItem {
  readonly kind: "extension";
  readonly id: string;
  readonly revision: string;
  readonly reason: AppInboxItemReason;
  readonly title: string;
  readonly projectName: string | null;
  readonly workspaceId: string | null;
  readonly occurredAt: string;
  readonly threadRef: ScopedThreadRef | null;
  readonly open: (host: AppHostContext) => void | Promise<void>;
  readonly markDone?: () => void | Promise<void>;
}

export type InboxListItem = DerivedThreadInboxItem | ExtensionInboxItem;

function threadInboxItemId(ref: ScopedThreadRef): string {
  return `${THREAD_INBOX_ITEM_PREFIX}${scopedThreadKey(ref)}`;
}

interface ChildPendingRequest {
  readonly id: string;
  readonly createdAt: string;
  readonly kind: "approval" | "user_input";
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function singleWorkspaceOwner(
  owners: ReadonlyMap<string, ReadonlySet<string>>,
  projectKey: string,
): string | null {
  const [workspaceId, ...others] = owners.get(projectKey) ?? [];
  return workspaceId !== undefined && others.length === 0 ? workspaceId : null;
}

/**
 * Indexes child subagent/side-chat pending requests onto their visible ancestor so a parent
 * surfacing `pendingSubagentRequest` gets a stable revision and accurate wait timestamp.
 */
function indexChildPendingRequests(
  threads: ReadonlyArray<InboxThreadShell>,
): ReadonlyMap<string, ChildPendingRequest> {
  const byKey = new Map<string, InboxThreadShell>();
  for (const thread of threads) {
    byKey.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread);
  }
  const byParent = new Map<string, ChildPendingRequest>();
  const record = (parentKey: string, candidate: ChildPendingRequest) => {
    const existing = byParent.get(parentKey);
    if (existing === undefined) {
      byParent.set(parentKey, candidate);
      return;
    }
    if (existing.kind !== "approval" && candidate.kind === "approval") {
      byParent.set(parentKey, candidate);
      return;
    }
    if (
      existing.kind === candidate.kind &&
      parseTimestampMs(candidate.createdAt) > parseTimestampMs(existing.createdAt)
    ) {
      byParent.set(parentKey, candidate);
    }
  };
  for (const child of threads) {
    const isSubagent = child.lineage.relationshipToParent === "subagent";
    const isSideChat = child.lineage.sideChat === true;
    if (!isSubagent && !isSideChat) continue;
    const request = child.source?.pendingRuntimeRequest;
    if (request == null || request.kind === "auth_refresh") continue;
    if (isSubagent && request.kind === "user_input" && request.userOnly !== true) continue;
    const candidate: ChildPendingRequest = {
      id: request.id,
      createdAt: DateTime.formatIso(request.createdAt),
      kind: request.kind === "user_input" ? "user_input" : "approval",
    };
    const seen = new Set<string>([child.id]);
    let parentId = child.lineage.parentThreadId;
    while (parentId !== null && !seen.has(parentId)) {
      seen.add(parentId);
      const parentKey = scopedThreadKey(scopeThreadRef(child.environmentId, parentId));
      record(parentKey, candidate);
      const parent = byKey.get(parentKey);
      parentId =
        parent?.lineage.relationshipToParent === "subagent" || parent?.lineage.sideChat === true
          ? parent.lineage.parentThreadId
          : null;
    }
  }
  return byParent;
}

function classifyThreadNeed(
  thread: InboxThreadShell,
  threadKey: string,
  childRequests: ReadonlyMap<string, ChildPendingRequest>,
): {
  readonly reason: DerivedInboxReason;
  readonly revision: string;
  readonly occurredAt: string;
} | null {
  const request = thread.source?.pendingRuntimeRequest ?? null;
  if (thread.hasPendingApprovals) {
    const approvalRequest =
      request !== null && request.kind !== "user_input" && request.kind !== "auth_refresh"
        ? request
        : null;
    return {
      reason: "approval",
      revision: approvalRequest ? `approval:${approvalRequest.id}` : `approval:${thread.updatedAt}`,
      occurredAt: approvalRequest
        ? DateTime.formatIso(approvalRequest.createdAt)
        : thread.updatedAt,
    };
  }
  if (thread.pendingSubagentRequest === "approval") {
    const child = childRequests.get(threadKey);
    const matching = child?.kind === "approval" ? child : null;
    return {
      reason: "approval",
      revision: matching
        ? `subagent-approval:${matching.id}`
        : `subagent-approval:${thread.latestRun?.runId ?? thread.updatedAt}`,
      occurredAt: matching ? matching.createdAt : thread.updatedAt,
    };
  }
  if (thread.hasPendingUserInput) {
    const questionRequest = request?.kind === "user_input" ? request : null;
    const occurredAt =
      thread.pendingUserInputAt ??
      (questionRequest ? DateTime.formatIso(questionRequest.createdAt) : thread.updatedAt);
    return {
      reason: "question",
      revision: questionRequest ? `question:${questionRequest.id}` : `question:${occurredAt}`,
      occurredAt,
    };
  }
  if (thread.pendingSubagentRequest === "user_input") {
    const child = childRequests.get(threadKey);
    const matching = child?.kind === "user_input" ? child : null;
    return {
      reason: "question",
      revision: matching
        ? `subagent-question:${matching.id}`
        : `subagent-question:${thread.latestRun?.runId ?? thread.updatedAt}`,
      occurredAt: matching ? matching.createdAt : thread.updatedAt,
    };
  }
  const latestRunFailed =
    !threadRuntimeIsActive(thread.runtime) &&
    (thread.latestRun?.status === "failed" ||
      thread.runtime?.status === "failed" ||
      (thread.latestRun === null && thread.source?.status === "failed"));
  if (latestRunFailed) {
    const revision =
      thread.latestRun?.status === "failed"
        ? `failed:${thread.latestRun.runId}`
        : thread.runtime?.lastErrorSource
          ? `failed:${thread.runtime.lastErrorSource}`
          : `failed:${thread.updatedAt}`;
    const occurredAt =
      thread.latestRun?.completedAt ??
      thread.latestRun?.startedAt ??
      thread.latestRun?.requestedAt ??
      thread.runtime?.updatedAt ??
      thread.updatedAt;
    return {
      reason: "failed",
      revision,
      occurredAt,
    };
  }
  return null;
}

export function deriveThreadInboxItems(input: {
  readonly threads: ReadonlyArray<InboxThreadShell>;
  readonly spaceEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly projectOwners: ReadonlyMap<string, ReadonlySet<string>>;
  /** The signed-in account; null leaves out threads that wait on a named person. */
  readonly viewerUserId: string | null;
  readonly now: string;
}): ReadonlyArray<DerivedThreadInboxItem> {
  const nonSpaceActive = input.threads.filter(
    (thread) =>
      thread.deletedAt === null &&
      thread.archivedAt === null &&
      !input.spaceEnvironmentIds.has(thread.environmentId),
  );
  const childRequests = indexChildPendingRequests(nonSpaceActive);
  const visible = filterVisibleThreadListThreads(nonSpaceActive, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const items: DerivedThreadInboxItem[] = [];
  for (const thread of visible) {
    if (thread.settledOverride === "settled") continue;
    // Trevize Cloud settles quiet threads on its own, without an override.
    if (thread.settledAt !== null && thread.settledOverride !== "active") continue;
    const waitingOnUserId = thread.source?.waitingOnUserId;
    if (
      waitingOnUserId !== undefined &&
      (waitingOnUserId === null || waitingOnUserId !== input.viewerUserId)
    ) {
      continue;
    }
    if (effectiveSnoozed(thread, { now: input.now })) continue;
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const threadKey = scopedThreadKey(threadRef);
    const need = classifyThreadNeed(thread, threadKey, childRequests);
    if (need === null) continue;
    const projectKey = scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    items.push({
      kind: "thread",
      id: threadInboxItemId(threadRef),
      revision: need.revision,
      reason: need.reason,
      title: thread.title,
      threadRef,
      projectId: thread.projectId,
      projectKey,
      workspaceId: singleWorkspaceOwner(input.projectOwners, projectKey),
      occurredAt: need.occurredAt,
    });
  }
  return items;
}

function toExtensionInboxItem(item: AppInboxItem): ExtensionInboxItem {
  return {
    kind: "extension",
    id: item.id,
    revision: item.revision,
    reason: item.reason,
    title: item.title,
    projectName: item.projectName ?? null,
    workspaceId: item.workspaceId,
    occurredAt: item.occurredAt,
    threadRef: item.threadRef ?? null,
    open: item.open,
    ...(item.markDone === undefined ? {} : { markDone: item.markDone }),
  };
}

export interface MergedInboxResult {
  readonly items: ReadonlyArray<InboxListItem>;
  /** All open items before applying local done records, used to prune stale records. */
  readonly openRecords: ReadonlyArray<InboxDoneRecord>;
  readonly extensionLoading: boolean;
  readonly extensionError: boolean;
}

export function mergeInboxItems(input: {
  readonly threadItems: ReadonlyArray<DerivedThreadInboxItem>;
  readonly extensionSnapshot: AppInboxSourceSnapshot | null;
  readonly doneRevisions: ReadonlyMap<string, string>;
}): MergedInboxResult {
  const byId = new Map<string, InboxListItem>();
  for (const item of input.threadItems) {
    byId.set(item.id, item);
  }
  for (const rawItem of input.extensionSnapshot?.items ?? []) {
    byId.set(rawItem.id, toExtensionInboxItem(rawItem));
  }
  const openRecords: InboxDoneRecord[] = [];
  const visible: InboxListItem[] = [];
  for (const item of byId.values()) {
    openRecords.push({ id: item.id, revision: item.revision });
    if (input.doneRevisions.get(item.id) !== item.revision) {
      visible.push(item);
    }
  }
  visible.sort(
    (left, right) =>
      parseTimestampMs(right.occurredAt) - parseTimestampMs(left.occurredAt) ||
      left.id.localeCompare(right.id),
  );
  return {
    items: visible,
    openRecords,
    extensionLoading: input.extensionSnapshot?.status === "loading",
    extensionError: input.extensionSnapshot?.status === "error",
  };
}

export function filterInboxItemsByQuery(
  items: ReadonlyArray<InboxListItem>,
  query: string,
  lookup: {
    readonly projectName: (item: InboxListItem) => string | null;
    readonly workspaceName: (item: InboxListItem) => string | null;
    readonly reasonLabel: (reason: AppInboxItemReason) => string;
  },
): ReadonlyArray<InboxListItem> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return items;
  return items.filter((item) => {
    const haystack = [
      item.title,
      lookup.projectName(item) ?? "",
      lookup.workspaceName(item) ?? "",
      lookup.reasonLabel(item.reason),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalized);
  });
}
