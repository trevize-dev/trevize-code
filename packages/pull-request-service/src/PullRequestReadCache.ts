import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import * as Persistable from "effect/persistence/Persistable";
import * as PersistedCache from "effect/persistence/PersistedCache";
import * as Persistence from "effect/persistence/Persistence";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { PullRequestOperationError, PullRequestUnavailableError } from "@t3tools/contracts";

const CONCURRENT_READS = 512;
const ENTRY_TTL_MILLIS = 60_000;
export const STORE_ID = "pr-v2";

type ReadError = PullRequestOperationError | PullRequestUnavailableError;

const snapshotStack = (
  frame: References.StackFrame | undefined,
): References.StackFrame | undefined => {
  if (frame === undefined) return undefined;
  const stack = frame.stack();
  return { name: frame.name, stack: () => stack, parent: snapshotStack(frame.parent) };
};

/**
 * Wrap a `Cache.get` so its lookup fiber inherits a materialized stack. The lazy
 * caller frame would otherwise retain the caller's request snapshot for the TTL.
 * Stay untraced so this helper does not introduce another lazy frame to retain.
 */
const detachStackFrame = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const frame = snapshotStack(yield* References.CurrentStackFrame);
  return yield* Effect.provideService(effect, References.CurrentStackFrame, frame);
});

const revisionCodec = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({ revision: Schema.String, expiresAt: Schema.Finite }),
  ),
);

class Read extends Persistable.Class<{
  payload: {
    key: string;
    revision: string;
    observedAt: number;
    lookup: Effect.Effect<string, ReadError>;
  };
}>()("PullRequestRead", {
  primaryKey: ({ key }) => key,
  success: Schema.Struct({
    payload: Schema.String,
    expiresAt: Schema.Finite,
    revision: Schema.optionalKey(Schema.String),
  }),
  error: Schema.Union([PullRequestOperationError, PullRequestUnavailableError]),
}) {
  matchesRevision(revision: string | undefined): boolean {
    const stored = revision?.split(":") ?? [];
    return this.revision
      .split(":")
      .every((value, index) => value === "" || value === stored[index]);
  }

  [Equal.symbol](that: unknown): boolean {
    return that instanceof Read && that.key === this.key && that.revision === this.revision;
  }
  [Hash.symbol](): number {
    return Hash.string(`${this.key}:${this.revision}`);
  }
}

export class PullRequestReadCache extends Context.Service<
  PullRequestReadCache,
  {
    readonly get: (
      key: string,
      lookup: Effect.Effect<string, ReadError>,
      scopes?: ReadonlyArray<string>,
    ) => Effect.Effect<string, ReadError>;
    readonly invalidate: (scope: string) => Effect.Effect<void>;
  }
>()("@t3tools/pull-request-service/PullRequestReadCache") {}

export const make = Effect.gen(function* () {
  const backing = yield* KeyValueStore.KeyValueStore;
  const random = yield* SecureRandom.SecureRandom;
  const digester = yield* Digest.Digest;
  const clock = yield* Clock.Clock;
  let enabled = true;
  const lock = yield* Semaphore.make(CONCURRENT_READS);
  const revisionWrites = yield* Semaphore.make(1);
  const digest = (key: string) =>
    digester.digest(Digest.sha256, new TextEncoder().encode(key)).pipe(Effect.map(Hex.encode));
  const revisions = yield* Cache.makeWith(
    () =>
      backing.get("revisions").pipe(
        Effect.flatMap((raw) => Schema.decodeEffect(revisionCodec)(raw ?? "{}")),
        Effect.catchTags({
          SchemaError: Effect.fn("PullRequestReadCache.recoverRevisions")(function* () {
            // Without scope revisions, persisted PR entries cannot be trusted.
            yield* backing.clear;
            yield* Effect.logWarning("PR cache reset after invalid scope revisions");
            return yield* Schema.decodeEffect(revisionCodec)("{}");
          }),
        }),
      ),
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  const timeToLive: Persistable.TimeToLiveFn<Read> = (exit) =>
    Exit.isSuccess(exit)
      ? Duration.millis(Math.max(0, exit.value.expiresAt - clock.currentTimeMillisUnsafe()))
      : Duration.zero;
  const cache = yield* PersistedCache.make(
    (request: Read) =>
      request.lookup.pipe(
        Effect.map((payload) => ({
          payload,
          // Invalidation does not wait for in-flight reads. Counting from when the read saw the
          // revisions makes its entry expire before any scope revision it predates, so once that
          // revision expires (and stops rejecting the entry) the entry is gone too.
          expiresAt: request.observedAt + ENTRY_TTL_MILLIS,
          revision: request.revision,
        })),
      ),
    {
      storeId: STORE_ID,
      timeToLive,
      inMemoryTTL: timeToLive,
      inMemoryCapacity: CONCURRENT_READS,
    },
  ).pipe(Effect.provide(Persistence.layerKvs));
  const refreshes = yield* Cache.makeWith(
    Effect.fn("PullRequestReadCache.refresh")(function* (request: Read) {
      const stored = yield* cache.get(request);
      if (request.matchesRevision(stored.revision)) return stored;
      yield* cache.invalidate(request);
      const reloaded = yield* cache.get(request);
      if (request.matchesRevision(reloaded.revision)) return reloaded;
      // An older read of the same key persisted its answer between the removal and the reload.
      return { ...reloaded, payload: yield* request.lookup };
    }),
    { capacity: CONCURRENT_READS, timeToLive: () => Duration.zero },
  );
  // A cache entry keeps the fiber that filled it, whose lazy stack frames would keep the caller's
  // data (e.g. a whole sync sweep) alive until eviction.
  return PullRequestReadCache.of({
    get: Effect.fn("PullRequestReadCache.get")(function* (key, lookup, scopes = []) {
      if (!enabled) return yield* lookup;
      const read = yield* Effect.cached(lookup);
      return yield* Effect.gen(function* () {
        // Snapshot between invalidations, so an entry never outlives a revision published after
        // its read began.
        const { now, current } = yield* revisionWrites.withPermits(1)(
          Effect.map(Cache.get(revisions, undefined), (current) => ({
            now: clock.currentTimeMillisUnsafe(),
            current,
          })),
        );
        const revision = scopes
          .map((scope) => {
            const value = current[scope];
            return value !== undefined && value.expiresAt > now ? value.revision : "";
          })
          .join(":");
        const request = new Read({
          key: yield* digest(key),
          revision,
          observedAt: now,
          lookup: read,
        });
        const stored = yield* cache.get(request);
        const result = request.matchesRevision(stored.revision)
          ? stored
          : yield* Cache.get(refreshes, request);
        // A lookup that began a full TTL before this snapshot may predate an invalidation whose
        // revision has since expired, so a read that joined it uses its own lookup instead.
        return result.expiresAt > now ? result.payload : yield* read;
      }).pipe(
        Effect.catchTags({
          KeyValueStoreError: () => read,
          PersistenceError: () => read,
          SchemaError: () => read,
        }),
        lock.withPermits(1),
      );
    }, detachStackFrame),
    invalidate: Effect.fn("PullRequestReadCache.invalidate")(
      function* (scope) {
        const now = clock.currentTimeMillisUnsafe();
        const current = yield* Cache.get(revisions, undefined);
        const next = Object.fromEntries(
          Object.entries(current).filter(([, value]) => value.expiresAt > now),
        );
        next[scope] = { revision: yield* random.uuidV4(), expiresAt: now + ENTRY_TTL_MILLIS };
        const encoded = yield* Schema.encodeEffect(revisionCodec)(next);
        yield* backing.set("revisions", encoded);
        yield* Cache.set(revisions, undefined, next);
      },
      Effect.catch(() => {
        enabled = false;
        return Effect.logWarning("PR cache disabled after clearing failed");
      }),
      Effect.uninterruptible,
      revisionWrites.withPermits(1),
      detachStackFrame,
    ),
  });
});

export const layerMemory = Layer.effect(PullRequestReadCache, make).pipe(
  Layer.provide(KeyValueStore.layerMemory),
);
