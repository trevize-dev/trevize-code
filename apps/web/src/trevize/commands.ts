import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import {
  TrevizeApi,
  TrevizeRefs,
  clearTrevizeApiKey,
  connectTrevizeEnvironment,
  fetchTrevizeRelayToken,
  loadTrevizeApiKey,
  saveTrevizeApiKey,
  TrevizeCloudProjects,
  TrevizeSync,
  awaitTrevizeDeviceSignIn,
  revokeTrevizeSession,
  startTrevizeDeviceSignIn,
  type TrevizeDeviceSignIn,
} from "@t3tools/client-runtime/trevize";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { isHostedStaticApp } from "../hostedPairing";

import { notifyTrevizeAccountChange } from "./accountEvents";
import { readStoredTrevizeSettings, updateStoredTrevizeSettings } from "./settingsStore";

export {
  TREVIZE_SETTINGS_STORAGE_KEY,
  defaultTrevizeBaseUrl,
  defaultTrevizeSettings,
} from "./settingsStore";
export const TrevizeClientSettings = TrevizeSync.TrevizeClientSettings;
export type TrevizeClientSettings = TrevizeSync.TrevizeClientSettings;

const requestSync = TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.syncNow));

const syncStateAtom = connectionAtomRuntime.atom(
  Stream.unwrap(
    TrevizeSync.TrevizeCloudSync.pipe(Effect.map((sync) => SubscriptionRef.changes(sync.state))),
  ),
  { initialValue: TrevizeSync.EMPTY_TREVIZE_CLOUD_SYNC_STATE },
);
/** What the Trevize Cloud sync last saw, including which saved environments sleep. */
export const syncStateValueAtom = Atom.make((get) =>
  Option.getOrElse(
    AsyncResult.value(get(syncStateAtom)),
    () => TrevizeSync.EMPTY_TREVIZE_CLOUD_SYNC_STATE,
  ),
).pipe(Atom.withLabel("trevize-cloud-sync-state"));

export const syncNow = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:sync-now",
  execute: (_input: void) => requestSync,
});

/** Wakes a sleeping Trevize environment and reconnects it. */
export const wakeEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:wake-environment",
  concurrency: {
    mode: "singleFlight",
    key: (environmentId: EnvironmentId) => environmentId,
  },
  execute: (environmentId: EnvironmentId) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.wake(environmentId))),
});

/** Gives up on a stuck start, starts the environment again and reconnects it. */
export const restartEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:restart-environment",
  concurrency: {
    mode: "singleFlight",
    key: (environmentId: EnvironmentId) => environmentId,
  },
  execute: (environmentId: EnvironmentId) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.restart(environmentId))),
});

/** The short-lived T3 Connect relay token for the signed-in Trevize account, if any. */
export const relayToken = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:relay-token",
  execute: (_input: void) =>
    loadTrevizeApiKey().pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(Option.none<string>()),
          onSome: (sessionToken) =>
            fetchTrevizeRelayToken(readStoredTrevizeSettings().baseUrl, sessionToken),
        }),
      ),
    ),
});

/**
 * Whether a Trevize credential is stored on this device. Refresh it after the
 * credential changes (see `onTrevizeAccountChange`).
 */
export const hasCredentialAtom = connectionAtomRuntime
  .atom(
    loadTrevizeApiKey().pipe(
      Effect.map(Option.isSome),
      Effect.orElseSucceed(() => false),
    ),
  )
  .pipe(Atom.withLabel("trevize-has-credential"));

export const loadApiKey = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:load-api-key",
  execute: (_input: void) => loadTrevizeApiKey(),
});

/** Checks a credential against Trevize, stores it, and returns the workspaces it can see. */
const signInWith = (config: TrevizeApi.TrevizeApiConfig) =>
  TrevizeApi.listWorkspaces(config).pipe(
    Effect.tap(() => saveTrevizeApiKey(config.apiKey)),
    Effect.tap(() => Effect.sync(notifyTrevizeAccountChange)),
    // The first sync must already use the URL just signed in to.
    Effect.tap(() =>
      Effect.sync(() =>
        updateStoredTrevizeSettings((current) => ({ ...current, baseUrl: config.baseUrl })),
      ),
    ),
    Effect.tap(() => requestSync),
  );

/** Signs in with a pasted API key. */
export const signIn = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:sign-in",
  execute: signInWith,
});

/** Asks Trevize for a code the user approves in their browser. */
export const startDeviceSignIn = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:start-device-sign-in",
  execute: (baseUrl: string) => startTrevizeDeviceSignIn(baseUrl),
});

/** Ends with an interrupt when `signal` aborts, e.g. on Cancel or unmount. */
const abortedBy = (signal: AbortSignal) =>
  Effect.callback<never>((resume) => {
    const abort = () => resume(Effect.interrupt);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });

/** Waits for the user to approve the code, then signs in with the session it grants. */
export const completeDeviceSignIn = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:complete-device-sign-in",
  execute: (input: { readonly signIn: TrevizeDeviceSignIn; readonly signal: AbortSignal }) =>
    awaitTrevizeDeviceSignIn(input.signIn).pipe(
      Effect.raceFirst(abortedBy(input.signal)),
      Effect.map((token) => ({ baseUrl: input.signIn.baseUrl, apiKey: token })),
      Effect.flatMap((config) =>
        signInWith(config).pipe(Effect.map((workspaces) => ({ config, workspaces }))),
      ),
    ),
});

/**
 * Forgets the credential, and ends the Trevize session when it came from a device sign-in.
 * The hosted web app may run on a shared computer, so there it also forgets the
 * environments Trevize paired, with their credentials.
 */
export const signOut = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:sign-out",
  execute: (config: TrevizeApi.TrevizeApiConfig) =>
    revokeTrevizeSession(config.baseUrl, config.apiKey).pipe(
      Effect.andThen(clearTrevizeApiKey()),
      Effect.andThen(
        isHostedStaticApp()
          ? TrevizeSync.TrevizeCloudSync.pipe(
              Effect.flatMap((sync) => sync.forgetManagedEnvironments),
            )
          : Effect.void,
      ),
      Effect.tap(() => Effect.sync(notifyTrevizeAccountChange)),
      Effect.tap(() => requestSync),
    ),
});

/** The stored Trevize URL and credential, or a failure asking to sign in. */
const storedApiConfig = loadTrevizeApiKey().pipe(
  Effect.flatMap(
    Option.match({
      onNone: () =>
        Effect.fail(
          new TrevizeApi.TrevizeApiError({
            reason: "unauthorized",
            message: "Sign in to Trevize first.",
          }),
        ),
      onSome: (apiKey): Effect.Effect<TrevizeApi.TrevizeApiConfig> =>
        Effect.succeed({ baseUrl: readStoredTrevizeSettings().baseUrl, apiKey }),
    }),
  ),
);

/** A Trevize Cloud project with the repositories its workspace can add. */
export const loadCloudProject = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:load-cloud-project",
  execute: Effect.fn("Trevize.loadCloudProject")(function* (projectId: string) {
    const config = yield* storedApiConfig;
    const project = yield* TrevizeApi.getProject(
      config,
      TrevizeRefs.TrevizeCloudProjectId.make(projectId),
    );
    const workspaceRepositories = yield* TrevizeApi.listRepositories(
      config,
      TrevizeRefs.TrevizeWorkspaceId.make(project.workspaceId),
    );
    return { project, workspaceRepositories };
  }),
});

/**
 * Replaces a Trevize Cloud project's repositories (Trevize ids or `owner/repo` names).
 * Target workspace is derived from the named project (never from global/UI state) and
 * verified when an expected workspaceId is supplied.
 */
export const updateCloudProjectRepositories = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:update-cloud-project-repositories",
  concurrency: {
    mode: "serial",
    key: (input: {
      readonly projectId: string;
      readonly workspaceId?: string;
      readonly repositories: ReadonlyArray<TrevizeApi.TrevizeProjectRepository>;
    }) => input.projectId,
  },
  execute: Effect.fn("Trevize.updateCloudProjectRepositories")(function* (input) {
    const config = yield* storedApiConfig;
    const cloudProjectId = TrevizeRefs.TrevizeCloudProjectId.make(input.projectId);
    const expectedWorkspaceId =
      input.workspaceId !== undefined
        ? TrevizeRefs.TrevizeWorkspaceId.make(input.workspaceId)
        : null;
    if (expectedWorkspaceId !== null) {
      const current = yield* TrevizeApi.getProject(config, cloudProjectId);
      if (current.workspaceId !== expectedWorkspaceId) {
        return yield* new TrevizeApi.TrevizeApiError({
          reason: "request",
          status: 409,
          message: `Project ${cloudProjectId} does not belong to workspace ${expectedWorkspaceId}.`,
        });
      }
    }
    return yield* TrevizeApi.updateProject(config, cloudProjectId, {
      repositories: input.repositories.map((repository) => ({
        repositoryId: repository.repositoryId,
        folder: repository.folder ?? null,
      })),
    });
  }),
});

/**
 * Every workspace with the repositories connected to it, which a cloud project is added from,
 * and the projects it has. A workspace whose repositories could not be listed has `null`.
 * Loaded while something reads it.
 */
export const cloudProjectSourcesAtom = connectionAtomRuntime
  .atom(
    Effect.gen(function* () {
      const config = yield* storedApiConfig;
      const workspaces = yield* TrevizeApi.listWorkspaces(config);
      return yield* Effect.forEach(
        workspaces,
        (workspace) =>
          Effect.all({
            repositories: TrevizeApi.listRepositories(config, workspace.id).pipe(
              Effect.orElseSucceed(() => null),
            ),
            // Only tells which repositories are a project already; adding checks again.
            projects: TrevizeApi.listProjects(config, workspace.id).pipe(
              Effect.orElseSucceed(() => []),
            ),
          }).pipe(
            Effect.map((listed): TrevizeCloudProjects.CloudWorkspaceSources => ({
              workspace,
              ...listed,
            })),
          ),
        { concurrency: 4 },
      );
    }),
  )
  .pipe(Atom.withLabel("trevize-cloud-project-sources"));

/**
 * The Trevize Cloud project of these connected repositories (`owner/repo`): the one the
 * workspace already has, else a new one named after them like the projects Trevize makes itself,
 * which every workspace member can start threads in.
 */
export const addCloudProject = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:add-cloud-project",
  concurrency: {
    mode: "singleFlight",
    key: (input: { readonly workspaceId: string; readonly repositories: ReadonlyArray<string> }) =>
      `${input.workspaceId}\0${input.repositories
        .map((name) => name.toLowerCase())
        .toSorted()
        .join("\0")}`,
  },
  execute: Effect.fn("Trevize.addCloudProject")(function* (input) {
    const config = yield* storedApiConfig;
    const existing = TrevizeCloudProjects.findCloudProject(
      yield* TrevizeApi.listProjects(config, input.workspaceId),
      input.repositories,
    );
    if (existing !== null) return { project: existing, created: false };
    // A project on a machine names its repository as its Git remote does, in lower case.
    const repositories = TrevizeCloudProjects.connectedRepositoryNames(
      input.repositories,
      yield* TrevizeApi.listRepositories(config, input.workspaceId).pipe(
        Effect.orElseSucceed(() => []),
      ),
    );
    const project = yield* TrevizeApi.createProject(config, {
      workspaceId: input.workspaceId,
      name: TrevizeCloudProjects.cloudProjectName(repositories),
      repositories,
      visibility: "workspace",
    });
    return { project, created: true };
  }),
});

export const listWorkspaces = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:list-workspaces",
  execute: (config: TrevizeApi.TrevizeApiConfig) => TrevizeApi.listWorkspaces(config),
});

export const listEnvironments = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:list-environments",
  execute: (input: {
    readonly config: TrevizeApi.TrevizeApiConfig;
    readonly workspaceId: string;
  }) => TrevizeApi.listEnvironments(input.config, input.workspaceId),
});

export const listRepositories = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:list-repositories",
  execute: (input: {
    readonly config: TrevizeApi.TrevizeApiConfig;
    readonly workspaceId: string;
  }) => TrevizeApi.listRepositories(input.config, input.workspaceId),
});

export const createEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:create-environment",
  execute: (input: {
    readonly config: TrevizeApi.TrevizeApiConfig;
    readonly workspaceId: string;
    readonly repositoryIds: ReadonlyArray<string>;
    readonly title: string;
  }) => TrevizeApi.createEnvironment(input.config, input),
});

export const stopEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:stop-environment",
  execute: (input: {
    readonly config: TrevizeApi.TrevizeApiConfig;
    readonly environmentId: string;
  }) => TrevizeApi.stopEnvironment(input.config, input.environmentId),
});

export const connectEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:connect-environment",
  concurrency: {
    mode: "singleFlight",
    key: (input: {
      readonly config: TrevizeApi.TrevizeApiConfig;
      readonly environment: TrevizeApi.TrevizeEnvironment;
    }) => input.environment.id,
  },
  execute: (input) => connectTrevizeEnvironment(input),
});

/** Makes a "My tasks" thread openable (waking or connecting its environment) and returns its route. */
export const openTask = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:open-task",
  concurrency: {
    mode: "singleFlight",
    key: (task: Pick<TrevizeApi.TrevizeThread, "id" | "environmentId" | "runtimeThreadId">) =>
      task.id,
  },
  execute: (task) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.openTask(task))),
});

/** Creates a space; Trevize launches its orchestrator in the background. */
export const createSpace = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:create-space",
  execute: (input: TrevizeSync.CreateSpaceInput) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.createSpace(input))),
});

/** Saves a space's name, icon, color, instructions or sandbox limit. */
export const updateSpace = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:update-space",
  execute: (input: { readonly spaceId: string; readonly patch: TrevizeApi.TrevizeSpacePatch }) =>
    TrevizeSync.TrevizeCloudSync.pipe(
      Effect.flatMap((sync) => sync.updateSpace(input.spaceId, input.patch)),
    ),
});

export const archiveSpace = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:archive-space",
  execute: (spaceId: string) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.archiveSpace(spaceId))),
});

/** Queues a first message while a space boots, or delivers it if already running. */
export const queueSpaceFirstMessage = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:queue-space-first-message",
  execute: (input: { readonly spaceId: string; readonly message: string }) =>
    TrevizeSync.TrevizeCloudSync.pipe(
      Effect.flatMap((sync) => sync.queueSpaceFirstMessage(input.spaceId, input.message)),
    ),
});

/** Sends a message directly to a space's orchestrator. */
export const sendSpaceMessage = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:send-space-message",
  execute: (input: { readonly spaceId: string; readonly message: string }) =>
    TrevizeSync.TrevizeCloudSync.pipe(
      Effect.flatMap((sync) => sync.sendSpaceMessage(input.spaceId, input.message)),
    ),
});

/** Restarts a space's failed or stopped primary environment. */
export const retrySpaceEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:retry-space-environment",
  concurrency: {
    mode: "singleFlight",
    key: (spaceId: string) => spaceId,
  },
  execute: (spaceId: string) =>
    TrevizeSync.TrevizeCloudSync.pipe(
      Effect.flatMap((sync) => sync.retrySpaceEnvironment(spaceId)),
    ),
});

/** Starts a cloud session; resolves with the new thread's route once it runs. */
export const launchSession = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:launch-session",
  execute: (input: TrevizeSync.LaunchSessionInput) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.launchSession(input))),
});

/** Archives a cloud session's environment on Trevize and forgets it here. */
export const archiveSession = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:archive-session",
  concurrency: {
    mode: "singleFlight",
    key: (environmentId: EnvironmentId) => environmentId,
  },
  execute: (environmentId: EnvironmentId) =>
    TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap((sync) => sync.archiveSession(environmentId))),
});

const withSync = <A, E>(
  f: (sync: TrevizeSync.TrevizeCloudSync["Service"]) => Effect.Effect<A, E>,
) => TrevizeSync.TrevizeCloudSync.pipe(Effect.flatMap(f));

/** A space's listed members; refresh it when its members dialog opens and after changes. */
export const spaceMembersAtom = Atom.family((spaceId: string) =>
  connectionAtomRuntime
    .atom(withSync((sync) => sync.listSpaceMembers(spaceId)))
    .pipe(Atom.withLabel(`trevize-space-members:${spaceId}`)),
);

/** Whom a workspace's spaces can add. */
export const workspaceMembersAtom = Atom.family((workspaceId: string) =>
  connectionAtomRuntime
    .atom(withSync((sync) => sync.listWorkspaceMembers(workspaceId)))
    .pipe(Atom.withLabel(`trevize-workspace-members:${workspaceId}`)),
);

/** Adds a workspace member to a space or changes their role. */
export const setSpaceMember = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:set-space-member",
  execute: (input: {
    readonly spaceId: string;
    readonly userId: string;
    readonly role: TrevizeApi.TrevizeSpaceRole;
  }) => withSync((sync) => sync.setSpaceMember(input)),
});

/** Removes someone from a space, or leaves it (`leaving`). */
export const removeSpaceMember = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:trevize:remove-space-member",
  execute: (input: {
    readonly spaceId: string;
    readonly userId: string;
    readonly leaving: boolean;
  }) => withSync((sync) => sync.removeSpaceMember(input)),
});
