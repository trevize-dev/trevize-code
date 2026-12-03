/**
 * Trevize sandboxes for remote delegation: Trevize's one-time pairing token is redeemed as a
 * full-access peer link, so `delegate_task` reaches a sandbox like any linked machine. The
 * sign-in comes from this server's own desktop client (`trevize.setServerCredential`).
 */
import {
  type EnvironmentId,
  type TrevizeSandboxArchiveInput,
  type TrevizeSandboxArchiveResult,
  type TrevizeSandboxStartInput,
  type TrevizeSandboxStartResult,
  OrchestratorMcpFailure,
  TrevizeServerCredential,
  TrevizeServerCredentialError,
} from "@t3tools/contracts";
import {
  TrevizeApiError,
  archiveEnvironment,
  createEnvironment,
  getEnvironment,
  githubRepositorySlug,
  listRepositories,
  listWorkspaces,
  requestConnect,
  type TrevizeApiConfig,
} from "@t3tools/shared/trevizeApi";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";

const CREDENTIAL_SECRET = "trevize-cloud-credential";
/** Trevize answers `starting` with seconds to wait; agents poll with `sleep`, so not too often. */
const MIN_RETRY_SECONDS = 10;
const MAX_RETRY_SECONDS = 30;

const NOT_SIGNED_IN =
  "This machine is not signed in to Trevize Cloud. Ask the user to sign in under Settings → Trevize Cloud in the Trevize desktop app, then retry.";

const CredentialJson = Schema.fromJsonString(TrevizeServerCredential);
const decodeCredential = Schema.decodeUnknownEffect(CredentialJson);
const encodeCredential = Schema.encodeEffect(CredentialJson);

export class TrevizeSandboxes extends Context.Service<
  TrevizeSandboxes,
  {
    /**
     * Without `sandboxId`, creates a sandbox with the calling thread's repository.
     * Each call asks Trevize once and links the sandbox once it runs, so a retry
     * never creates a second one and no call outlasts a provider's tool timeout.
     */
    readonly start: (
      scope: McpInvocationContext.McpInvocationScope,
      input: TrevizeSandboxStartInput,
    ) => Effect.Effect<TrevizeSandboxStartResult, OrchestratorMcpFailure>;
    /** Forgets the sandbox's link here, then stops it for good on Trevize. */
    readonly archive: (
      input: TrevizeSandboxArchiveInput,
    ) => Effect.Effect<TrevizeSandboxArchiveResult, OrchestratorMcpFailure>;
  }
>()("t3/trevize/TrevizeSandboxes") {}

const failure = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

const fromApiError = (error: TrevizeApiError) =>
  error.reason === "unauthorized"
    ? failure(
        "capability_denied",
        "Trevize Cloud rejected this machine's sign-in. Ask the user to sign in again under Settings → Trevize Cloud.",
      )
    : failure("orchestration_error", error.message);

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** Stores the sign-in agents here start sandboxes with; null forgets it. */
export const setCredential = Effect.fn("TrevizeSandboxes.setCredential")(function* (
  credential: TrevizeServerCredential | null,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  yield* (
    credential === null
      ? secrets.remove(CREDENTIAL_SECRET)
      : encodeCredential(credential).pipe(
          Effect.flatMap((json) => secrets.set(CREDENTIAL_SECRET, new TextEncoder().encode(json))),
        )
  ).pipe(
    Effect.mapError(
      (cause) =>
        new TrevizeServerCredentialError({
          message: `Could not store the Trevize sign-in: ${cause.message}`,
        }),
    ),
  );
});

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const http = yield* HttpClient.HttpClient;
  const peerLinks = yield* PeerLinks.PeerLinks;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;

  const api = <A>(effect: Effect.Effect<A, TrevizeApiError, HttpClient.HttpClient>) =>
    effect.pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.mapError(fromApiError));

  const requireConfig = Effect.gen(function* () {
    const stored = yield* secrets
      .get(CREDENTIAL_SECRET)
      .pipe(Effect.mapError((cause) => failure("orchestration_error", cause.message)));
    if (Option.isNone(stored)) return yield* failure("capability_denied", NOT_SIGNED_IN);
    const config: TrevizeApiConfig = yield* decodeCredential(
      new TextDecoder().decode(stored.value),
    ).pipe(Effect.mapError(() => failure("capability_denied", NOT_SIGNED_IN)));
    return config;
  });

  /** The calling thread's GitHub repository, as Trevize names it (`owner/repo`). */
  const callerRepository = Effect.fn("TrevizeSandboxes.callerRepository")(function* (
    scope: McpInvocationContext.McpInvocationScope,
  ) {
    const threadScope = yield* McpInvocationContext.requireThreadScope(scope, "t3_sandbox_start");
    const { thread } = yield* threads
      .getThreadRecords(threadScope.thread.threadId, [])
      .pipe(Effect.mapError((cause) => failure("orchestration_error", cause.message)));
    const project = yield* projects.getById(thread.projectId).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined),
    );
    const slug =
      project === undefined
        ? null
        : githubRepositorySlug(yield* repositoryIdentities.resolve(project.workspaceRoot));
    if (slug === null) {
      return yield* failure(
        "invalid_request",
        "A sandbox clones this project's GitHub repository, and this project has no GitHub remote.",
      );
    }
    return slug;
  });

  /** The first workspace, in Trevize's order, with the repository connected. */
  const workspaceFor = Effect.fn("TrevizeSandboxes.workspaceFor")(function* (
    config: TrevizeApiConfig,
    repository: string,
  ) {
    const wanted = repository.toLowerCase();
    for (const workspace of yield* api(listWorkspaces(config))) {
      const repositories = yield* api(listRepositories(config, workspace.id)).pipe(
        Effect.orElseSucceed(() => []),
      );
      if (repositories.some((candidate) => candidate.fullName.toLowerCase() === wanted)) {
        return workspace.id;
      }
    }
    return yield* failure(
      "invalid_request",
      `No Trevize workspace has ${repository} connected. Ask the user to connect it in Trevize (workspace settings → GitHub), then retry.`,
    );
  });

  const linkWhenReady = Effect.fn("TrevizeSandboxes.linkWhenReady")(function* (
    config: TrevizeApiConfig,
    sandboxId: string,
  ) {
    const connect = yield* api(requestConnect(config, sandboxId));
    switch (connect.status) {
      case "starting":
        return {
          status: "starting",
          sandboxId,
          retryAfterSeconds: Math.min(
            MAX_RETRY_SECONDS,
            Math.max(MIN_RETRY_SECONDS, connect.retryAfterSeconds),
          ),
        } as const;
      case "failed":
        return yield* failure(
          "orchestration_error",
          connect.error
            ? `The sandbox failed to start: ${connect.error}`
            : "The sandbox failed to start.",
        );
      case "ready": {
        // Calling again once linked reuses the link; the fresh pairing token goes unused.
        const { link } = yield* peerLinks
          .linkUnlessLinked({
            url: connect.httpBaseUrl,
            pairingCode: connect.pairingToken,
            access: "full-access",
            expectedLabel: connect.label,
          })
          .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
        return {
          status: "ready",
          sandboxId,
          environmentId: link.environmentId,
          label: link.label,
        } as const;
      }
    }
  });

  const start: TrevizeSandboxes["Service"]["start"] = Effect.fn("TrevizeSandboxes.start")(
    function* (scope, input) {
      if (!(yield* peerLinks.enabled)) {
        return yield* failure("capability_denied", PeerLinks.LINKED_ENVIRONMENTS_OFF);
      }
      const config = yield* requireConfig;
      if (input.sandboxId !== undefined) return yield* linkWhenReady(config, input.sandboxId);
      const repository = yield* callerRepository(scope);
      const workspaceId = yield* workspaceFor(config, repository);
      const created = yield* api(
        createEnvironment(config, {
          workspaceId,
          repositoryIds: [repository],
          title: `Delegated tasks · ${repository}`,
        }),
      );
      return yield* linkWhenReady(config, created.id);
    },
  );

  const archive: TrevizeSandboxes["Service"]["archive"] = Effect.fn("TrevizeSandboxes.archive")(
    function* ({ sandboxId }) {
      const config = yield* requireConfig;
      const sandbox = yield* api(getEnvironment(config, sandboxId));
      const origin = originOf(sandbox.httpBaseUrl);
      const links = yield* peerLinks.names.pipe(
        Effect.flatMap((names) =>
          Effect.forEach(names, (name) => peerLinks.get(name.environmentId)),
        ),
        Effect.mapError((error) => failure("orchestration_error", error.message)),
      );
      const linked = links
        .flatMap((link) => (Option.isSome(link) ? [link.value] : []))
        .find((link) => link.urls.some((url) => originOf(url) === origin));
      let environmentId: EnvironmentId | null = null;
      if (linked !== undefined) {
        // Unlinked first, so a remote task's follower stops instead of retrying a stopped sandbox.
        yield* peerLinks
          .unlink(linked.environmentId)
          .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
        environmentId = linked.environmentId;
      }
      yield* api(archiveEnvironment(config, sandboxId));
      return { sandboxId, environmentId };
    },
  );

  return TrevizeSandboxes.of({ start, archive });
});

export const layer = Layer.effect(TrevizeSandboxes, make);
