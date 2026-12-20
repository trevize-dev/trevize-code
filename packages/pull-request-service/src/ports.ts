import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import {
  DEFAULT_SERVER_SETTINGS,
  SourceControlProviderKind,
  type OrchestrationProjectShell,
  type ProjectId,
  type RepositoryIdentity,
  type ServerSettings,
  type SourceControlProviderError,
} from "@t3tools/contracts";
import type {
  SourceControlProvider,
  SourceControlProviderContext,
} from "@t3tools/source-control-core/server/SourceControlProvider";

export type SourceControlProviderApi = SourceControlProvider["Service"];

export class PullRequestPortError extends Schema.TaggedError<PullRequestPortError>()(
  "PullRequestPortError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

export class PullRequestProjectSource extends Context.Service<
  PullRequestProjectSource,
  {
    readonly topologyRevision: Effect.Effect<number>;
    readonly getShell: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, PullRequestPortError>;
    readonly listShells: (options?: {
      readonly projectIds?: ReadonlyArray<ProjectId>;
    }) => Effect.Effect<ReadonlyArray<OrchestrationProjectShell>, PullRequestPortError>;
  }
>()("@t3tools/pull-request-service/ports/PullRequestProjectSource") {}

export class PullRequestSettingsSource extends Context.Service<
  PullRequestSettingsSource,
  {
    readonly getSettings: Effect.Effect<ServerSettings, PullRequestPortError>;
    readonly subscribeChanges: Effect.Effect<Stream.Stream<ServerSettings>, never, Scope.Scope>;
  }
>()("@t3tools/pull-request-service/ports/PullRequestSettingsSource") {
  static readonly layerDefault = Layer.succeed(PullRequestSettingsSource, {
    getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    subscribeChanges: Effect.succeed(Stream.never),
  });
}

export class PullRequestRepositoryIdentityResolver extends Context.Service<
  PullRequestRepositoryIdentityResolver,
  {
    readonly resolve: (workspaceRoot: string) => Effect.Effect<RepositoryIdentity | null>;
  }
>()("@t3tools/pull-request-service/ports/PullRequestRepositoryIdentityResolver") {
  static readonly layerNoop = Layer.succeed(PullRequestRepositoryIdentityResolver, {
    resolve: Effect.fn("PullRequestRepositoryIdentityResolver.resolve")(() => Effect.succeed(null)),
  });
}

export class PullRequestSourceControlProviderResolver extends Context.Service<
  PullRequestSourceControlProviderResolver,
  {
    readonly get: (
      kind: SourceControlProviderKind,
    ) => Effect.Effect<SourceControlProviderApi | null, SourceControlProviderError>;
    readonly resolveHandle: (input: {
      readonly cwd: string;
      readonly context: SourceControlProviderContext;
    }) => Effect.Effect<
      { readonly context: SourceControlProviderContext | null },
      SourceControlProviderError
    >;
  }
>()("@t3tools/pull-request-service/ports/PullRequestSourceControlProviderResolver") {
  static readonly layerNoop = Layer.succeed(PullRequestSourceControlProviderResolver, {
    get: Effect.fn("PullRequestSourceControlProviderResolver.get")(() => Effect.succeed(null)),
    resolveHandle: Effect.fn("PullRequestSourceControlProviderResolver.resolveHandle")(
      ({ context }) => Effect.succeed({ context }),
    ),
  });
}

export const PullRequestFilesViewedScope = Schema.Struct({
  provider: SourceControlProviderKind,
  host: Schema.String,
  repository: Schema.String,
  number: Schema.Int,
  viewer: Schema.String,
});
export type PullRequestFilesViewedScope = typeof PullRequestFilesViewedScope.Type;

export const PullRequestFileViewedMark = Schema.Struct({
  path: Schema.String,
  /** Empty means the host confirms deletion; null means no baseline, so the mark stays cleared until replaced. */
  revision: Schema.NullOr(Schema.String),
});
export type PullRequestFileViewedMark = typeof PullRequestFileViewedMark.Type;

export interface SetPullRequestFilesViewedInput extends PullRequestFilesViewedScope {
  readonly files: ReadonlyArray<PullRequestFileViewedMark & { readonly viewed: boolean }>;
  readonly viewedAt: string;
}

export interface PullRequestFilesViewedPage {
  readonly files: ReadonlyArray<PullRequestFileViewedMark>;
  readonly truncated: boolean;
}

const MAX_FILES_VIEWED_ROWS = 500;

function scopeKey(scope: PullRequestFilesViewedScope): string {
  return `${scope.provider}\0${scope.host}\0${scope.repository}\0${scope.number}\0${scope.viewer}`;
}

export class PullRequestFilesViewedStore extends Context.Service<
  PullRequestFilesViewedStore,
  {
    readonly list: (
      input: PullRequestFilesViewedScope,
    ) => Effect.Effect<PullRequestFilesViewedPage, PullRequestPortError>;
    readonly set: (
      input: SetPullRequestFilesViewedInput,
    ) => Effect.Effect<void, PullRequestPortError>;
  }
>()("@t3tools/pull-request-service/ports/PullRequestFilesViewedStore") {
  static readonly layerNoop = Layer.succeed(PullRequestFilesViewedStore, {
    list: Effect.fn("PullRequestFilesViewedStore.list")(() =>
      Effect.succeed({ files: [], truncated: false }),
    ),
    set: Effect.fn("PullRequestFilesViewedStore.set")(() => Effect.void),
  });

  static readonly layerMemory = Layer.sync(PullRequestFilesViewedStore, () => {
    const records = new Map<string, Map<string, string | null>>();
    return PullRequestFilesViewedStore.of({
      list: Effect.fn("PullRequestFilesViewedStore.list")((input) =>
        Effect.sync(() => {
          const marks = records.get(scopeKey(input));
          if (marks === undefined) return { files: [], truncated: false };
          const sorted = [...marks.entries()]
            .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([path, revision]) => ({ path, revision }));
          return {
            files: sorted.slice(0, MAX_FILES_VIEWED_ROWS),
            truncated: sorted.length > MAX_FILES_VIEWED_ROWS,
          };
        }),
      ),
      set: Effect.fn("PullRequestFilesViewedStore.set")((input) =>
        Effect.sync(() => {
          const key = scopeKey(input);
          let marks = records.get(key);
          for (const file of input.files) {
            if (file.viewed) {
              if (marks === undefined) {
                marks = new Map<string, string | null>();
                records.set(key, marks);
              }
              marks.set(file.path, file.revision);
            } else {
              marks?.delete(file.path);
            }
          }
          if (marks !== undefined && marks.size === 0) {
            records.delete(key);
          }
        }),
      ),
    });
  });
}
