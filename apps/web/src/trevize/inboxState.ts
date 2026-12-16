import { useAtomValue } from "@effect/atom-react";
import { TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  getActiveAppExtension,
  hostAuthenticatedUserIdAtom,
} from "../appExtension/activeExtension";
import type { AppExtension, AppInboxSource, AppInboxSourceSnapshot } from "../appExtension/types";
import { isGuestPage } from "~/guestPage";
import { useNowMinute } from "~/hooks/useNowMinute";
import {
  useAllEnvironmentShellsBootstrapped,
  useDelegatedUnderParent,
  useQuietThreadShells,
} from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import { allEnvironmentProjectSnapshotsReadyAtom } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import { syncStateValueAtom } from "./commands";
import {
  deriveThreadInboxItems,
  mergeInboxItems,
  THREAD_INBOX_ITEM_PREFIX,
  type InboxListItem,
  type MergedInboxResult,
} from "./inbox";
import {
  defaultInboxDoneStore,
  readExtensionInboxSnapshot,
  type InboxDoneStore,
} from "./inboxDoneStore";
import { useSpaceEnvironmentIds } from "./Spaces";
import { useWorkView, workViewAtom } from "./workView";

const NO_EXTENSION_INBOX_ATOM = Atom.make<AppInboxSourceSnapshot | null>(null).pipe(
  Atom.withLabel("trevize-inbox-extension:none"),
);

const safeExtensionInboxAtom = Atom.family((source: AppInboxSource) =>
  Atom.make((get): AppInboxSourceSnapshot | null => readExtensionInboxSnapshot(source, get)).pipe(
    Atom.withLabel("trevize-inbox-extension"),
  ),
);

const spaceEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
  const trevizeEnvironments = get(syncStateValueAtom).environments;
  const presentations = get(environmentPresentations.presentationsAtom);
  return TrevizeSpaces.spaceEnvironmentIds(
    trevizeEnvironments,
    [...presentations.values()].map((presentation) => presentation.entry),
  );
}).pipe(Atom.withLabel("trevize-inbox-space-environments"));

function useExtensionInboxSnapshot(
  extension: AppExtension = getActiveAppExtension(),
): AppInboxSourceSnapshot | null {
  const source = extension.inboxSource;
  return useAtomValue(
    source === undefined ? NO_EXTENSION_INBOX_ATOM : safeExtensionInboxAtom(source),
  );
}

export interface InboxViewState extends MergedInboxResult {
  readonly isLoading: boolean;
  readonly markDone: (item: InboxListItem) => void;
}

export function useInboxItems(options?: {
  readonly extension?: AppExtension;
  readonly doneStore?: InboxDoneStore;
}): InboxViewState {
  const extension = options?.extension ?? getActiveAppExtension();
  const doneStore = options?.doneStore ?? defaultInboxDoneStore;
  const threads = useQuietThreadShells();
  const spaceEnvironmentIds = useSpaceEnvironmentIds();
  const delegatedUnderParent = useDelegatedUnderParent();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const { owners } = useWorkView();
  const viewerUserId = useAtomValue(hostAuthenticatedUserIdAtom);
  const nowMinute = useNowMinute();
  const doneRevisions = useAtomValue(doneStore.doneRevisionsAtom);
  const extensionSnapshot = useExtensionInboxSnapshot(extension);

  const threadItems = deriveThreadInboxItems({
    threads,
    spaceEnvironmentIds,
    delegatedUnderParent,
    projectOwners: owners,
    viewerUserId,
    now: `${nowMinute}:00.000Z`,
  });
  const merged = mergeInboxItems({
    threadItems,
    extensionSnapshot,
    doneRevisions,
  });

  const markDone = (item: InboxListItem) => {
    if (item.kind === "extension" && item.markDone !== undefined) {
      void item.markDone();
      return;
    }
    doneStore.markDone({ id: item.id, revision: item.revision });
  };

  return {
    ...merged,
    isLoading: !bootstrapped || merged.extensionLoading,
    markDone,
  };
}

export function useInboxCount(options?: {
  readonly extension?: AppExtension;
  readonly doneStore?: InboxDoneStore;
}): number {
  return useInboxItems(options).items.length;
}

/**
 * Drops local done records whose item or revision is no longer open once the corresponding
 * source has a live snapshot, so offline or loading states never wipe valid records.
 */
export function startInboxDonePruning(
  registry: AtomRegistry.AtomRegistry,
  options?: {
    readonly extension?: AppExtension;
    readonly doneStore?: InboxDoneStore;
  },
): () => void {
  if (isGuestPage()) return () => {};
  const extension = options?.extension ?? getActiveAppExtension();
  const doneStore = options?.doneStore ?? defaultInboxDoneStore;
  const extensionSource = extension.inboxSource;
  const extensionAtom =
    extensionSource === undefined
      ? NO_EXTENSION_INBOX_ATOM
      : safeExtensionInboxAtom(extensionSource);

  const pruneIfReady = () => {
    const done = registry.get(doneStore.doneRevisionsAtom);
    if (done.size === 0) return;
    const viewerUserId = registry.get(hostAuthenticatedUserIdAtom);
    // Until the account is known, cloud threads look like someone else's.
    const threadsReady =
      viewerUserId !== null && registry.get(allEnvironmentProjectSnapshotsReadyAtom);
    const extensionSnapshot = registry.get(extensionAtom);
    const extensionReady = extensionSnapshot === null || extensionSnapshot.status === "ready";
    if (!threadsReady && !extensionReady) return;
    const threadItems = threadsReady
      ? deriveThreadInboxItems({
          threads: registry.get(environmentThreadShells.quietThreadShellsAtom),
          spaceEnvironmentIds: registry.get(spaceEnvironmentIdsAtom),
          delegatedUnderParent: registry.get(environmentThreadShells.delegatedUnderParentAtom),
          projectOwners: registry.get(workViewAtom).owners,
          viewerUserId,
          now: new Date().toISOString(),
        })
      : [];
    const merged = mergeInboxItems({
      threadItems,
      extensionSnapshot: extensionReady ? extensionSnapshot : null,
      doneRevisions: done,
    });
    doneStore.prune(merged.openRecords, (id) =>
      id.startsWith(THREAD_INBOX_ITEM_PREFIX) ? threadsReady : extensionReady,
    );
  };

  const unsubscribes = [
    registry.subscribe(allEnvironmentProjectSnapshotsReadyAtom, pruneIfReady),
    registry.subscribe(environmentThreadShells.quietThreadShellsAtom, pruneIfReady),
    registry.subscribe(extensionAtom, pruneIfReady),
  ];
  pruneIfReady();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
