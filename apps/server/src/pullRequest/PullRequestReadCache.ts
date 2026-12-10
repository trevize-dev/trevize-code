import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as KeyValueStore from "effect/persistence/KeyValueStore";
import {
  PullRequestReadCache,
  STORE_ID,
  make,
} from "@t3tools/pull-request-service/PullRequestReadCache";
import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";

export { PullRequestReadCache, make };

// Entry filenames are the URI-encoded `<storeId>:<key>`; the scope revisions file has
// no store id. Effect before 4.1 wrote `<storeId><key>`, still pruned here.
const ENTRY_FILE_NAME = new RegExp(`^${STORE_ID}(?:%3A)?[0-9a-f]{64}$`);
/**
 * A file untouched for a day is long expired; the day only leaves slack for
 * clock changes.
 */
const ENTRY_FILE_MAX_AGE = Duration.days(1);

/**
 * The persisted cache drops an expired entry only when it is read again, so
 * files for PRs nobody reopens would otherwise stay forever.
 */
const pruneExpiredEntryFiles = Effect.fn("PullRequestReadCache.pruneExpiredEntryFiles")(function* (
  directory: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cutoff = (yield* Clock.currentTimeMillis) - Duration.toMillis(ENTRY_FILE_MAX_AGE);
  const entries = (yield* fileSystem.readDirectory(directory)).filter((name) =>
    ENTRY_FILE_NAME.test(name),
  );
  const [, failures] = yield* Effect.partition(entries, (name) => {
    const entryPath = path.join(directory, name);
    return fileSystem.stat(entryPath).pipe(
      Effect.flatMap((info) =>
        Option.exists(info.mtime, (mtime) => mtime.getTime() < cutoff)
          ? fileSystem.remove(entryPath)
          : Effect.void,
      ),
      Effect.catchReason("PlatformError", "NotFound", () => Effect.void),
    );
  });
  if (failures.length > 0) {
    yield* Effect.logWarning("Failed to prune some PR cache files", {
      failed: failures.length,
      cause: failures[0],
    });
  }
});

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const directory = path.join(config.providerStatusCacheDir, "pull-requests");
    return Layer.effect(PullRequestReadCache, make).pipe(
      Layer.provide(
        // Memoize cleanup acquisition with the store; Layer.tap runs per consumer.
        Layer.effectDiscard(
          forkParked(
            pruneExpiredEntryFiles(directory).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Failed to prune PR cache files", { cause }),
              ),
              Effect.repeat(Schedule.spaced(Duration.hours(1))),
            ),
          ),
        ).pipe(
          Layer.provideMerge(KeyValueStore.layerFileSystem(directory)),
          Layer.catch(() =>
            Layer.effectDiscard(
              Effect.logWarning("PR cache directory unavailable; using memory cache"),
            ).pipe(Layer.provideMerge(KeyValueStore.layerMemory)),
          ),
        ),
      ),
    );
  }),
);
