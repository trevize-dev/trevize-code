import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import type { AppInboxSource, AppInboxSourceSnapshot } from "../appExtension/types";
import { resolveStorage } from "~/lib/storage";
import type { InboxDoneRecord } from "./inbox";

/**
 * Storage boundary for Inbox items marked as done without acting on them.
 * Swap this implementation for a synced store without changing Inbox callers.
 */
export interface InboxDoneStore {
  readonly doneRevisionsAtom: Atom.Atom<ReadonlyMap<string, string>>;
  readonly markDone: (record: InboxDoneRecord) => void;
  readonly prune: (
    openItems: ReadonlyArray<InboxDoneRecord>,
    canPruneId?: (id: string) => boolean,
  ) => void;
}

const PersistedInboxDone = Schema.Struct({
  done: Schema.Record(Schema.String, Schema.String),
});

const decodePersisted = Schema.decodeUnknownOption(PersistedInboxDone);

/** Drops stored done records whose item or revision is no longer open. */
export function pruneInboxDoneRecords(
  done: ReadonlyMap<string, string>,
  openItems: ReadonlyArray<InboxDoneRecord>,
  canPruneId: (id: string) => boolean = () => true,
): ReadonlyMap<string, string> {
  if (done.size === 0) return done;
  const openRevisions = new Map<string, string>();
  for (const item of openItems) {
    openRevisions.set(item.id, item.revision);
  }
  let changed = false;
  const next = new Map<string, string>();
  for (const [id, revision] of done) {
    if (!canPruneId(id) || openRevisions.get(id) === revision) {
      next.set(id, revision);
    } else {
      changed = true;
    }
  }
  return changed ? next : done;
}

interface PersistedDoneState {
  readonly done: Readonly<Record<string, string>>;
}

function recordToMap(done: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
  return new Map(Object.entries(done));
}

export function createLocalInboxDoneStore(options?: {
  readonly name?: string;
  readonly storage?: StateStorage;
}): InboxDoneStore {
  const storageName = options?.name ?? "t3code:trevize:inbox-done:v1";
  const useStore = create<PersistedDoneState>()(
    persist((): PersistedDoneState => ({ done: {} }), {
      name: storageName,
      storage: createJSONStorage(
        () =>
          options?.storage ??
          resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      merge: (persisted, current) =>
        Option.match(decodePersisted(persisted), {
          onNone: () => current,
          onSome: ({ done }) => ({ done }),
        }),
    }),
  );

  let cachedDone = useStore.getState().done;
  let cachedMap = recordToMap(cachedDone);
  const currentMap = (): ReadonlyMap<string, string> => {
    const done = useStore.getState().done;
    if (done !== cachedDone) {
      cachedDone = done;
      cachedMap = recordToMap(done);
    }
    return cachedMap;
  };

  const doneRevisionsAtom = Atom.make((get) => {
    get.addFinalizer(
      useStore.subscribe(() => {
        get.setSelf(currentMap());
      }),
    );
    return currentMap();
  }).pipe(Atom.withLabel("trevize-inbox-done"));

  return {
    doneRevisionsAtom,
    markDone: ({ id, revision }) => {
      const { done } = useStore.getState();
      if (done[id] === revision) return;
      useStore.setState({ done: { ...done, [id]: revision } });
    },
    prune: (openItems, canPruneId) => {
      const current = currentMap();
      const pruned = pruneInboxDoneRecords(current, openItems, canPruneId);
      if (pruned === current) return;
      useStore.setState({ done: Object.fromEntries(pruned) });
    },
  };
}

export const defaultInboxDoneStore: InboxDoneStore = createLocalInboxDoneStore();

/** Reads an extension inbox source without letting a throwing atom hide derived items. */
export function readExtensionInboxSnapshot(
  source: AppInboxSource | undefined,
  read: <A>(atom: Atom.Atom<A>) => A,
): AppInboxSourceSnapshot | null {
  if (source === undefined) return null;
  try {
    return read(source.itemsAtom);
  } catch {
    return { status: "error" };
  }
}
