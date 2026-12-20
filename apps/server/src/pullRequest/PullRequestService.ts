import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  PullRequestFilesViewedStore,
  PullRequestPortError,
  PullRequestProjectSource,
  PullRequestRepositoryIdentityResolver,
  PullRequestSettingsSource,
  PullRequestSourceControlProviderResolver,
} from "@t3tools/pull-request-service/ports";
import {
  PullRequestService,
  isHeadSha,
  make as makeCore,
  type PullRequestError,
  type PullRequestMergeEvent,
  type SupportedProject,
} from "@t3tools/pull-request-service/PullRequestService";

import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";

export {
  PullRequestService,
  isHeadSha,
  type PullRequestError,
  type PullRequestMergeEvent,
  type SupportedProject,
};

const toPortError = (operation: string) => (cause: unknown) =>
  new PullRequestPortError({ operation, cause });

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const sourceControlProviders = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const filesViewedStore = yield* PullRequestFilesViewed.PullRequestFilesViewedRepository;

  return yield* makeCore.pipe(
    Effect.provideService(PullRequestProjectSource, {
      topologyRevision: projects.topologyRevision,
      getShell: (projectId) =>
        projects.getShell(projectId).pipe(Effect.mapError(toPortError("projects.getShell"))),
      listShells: (options) =>
        projects.listShells(options).pipe(Effect.mapError(toPortError("projects.listShells"))),
    }),
    Effect.provideService(PullRequestSettingsSource, {
      getSettings: serverSettings.getSettings.pipe(
        Effect.mapError(toPortError("settings.getSettings")),
      ),
      subscribeChanges: serverSettings.subscribeChanges,
    }),
    Effect.provideService(PullRequestRepositoryIdentityResolver, repositoryIdentities),
    Effect.provideService(PullRequestSourceControlProviderResolver, sourceControlProviders),
    Effect.provideService(PullRequestFilesViewedStore, {
      list: (input) =>
        filesViewedStore.list(input).pipe(Effect.mapError(toPortError("filesViewed.list"))),
      set: (input) =>
        filesViewedStore.set(input).pipe(Effect.mapError(toPortError("filesViewed.set"))),
    }),
  );
});

export const layer = Layer.effect(PullRequestService, make);
