import {
  type AuthClientPresentationMetadata,
  type DesktopSshEnvironmentBootstrap,
  type DesktopSshEnvironmentTarget,
  EnvironmentId,
  type OrchestrationV2ThreadStreamItem,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import type { ConnectionAttemptError } from "../connection/model.ts";

export interface PreparedSshEnvironment {
  readonly bootstrap: DesktopSshEnvironmentBootstrap;
  readonly bearerToken: string;
}

export interface ProvisionedSshEnvironment extends PreparedSshEnvironment {
  /** Settles the tunnel opened for this add after the save succeeds or fails. */
  readonly finishTunnelClaim?: (retain: boolean) => Effect.Effect<void>;
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** Stable for one signed-in session, including same-account token refreshes. */
export interface CloudSessionIdentity {
  readonly accountId: string;
}

export class CloudSession extends Context.Service<
  CloudSession,
  {
    readonly identity: Effect.Effect<Option.Option<CloudSessionIdentity>>;
    readonly clerkToken: Effect.Effect<string, ConnectionAttemptError>;
  }
>()("@t3tools/client-runtime/platform/capabilities/CloudSession") {}

export class RelayDeviceIdentity extends Context.Service<
  RelayDeviceIdentity,
  {
    readonly deviceId: Effect.Effect<Option.Option<string>, ConnectionAttemptError>;
  }
>()("@t3tools/client-runtime/platform/capabilities/RelayDeviceIdentity") {}

/**
 * A random id this client keeps across launches. Environments it connects to
 * record its hash, so two environments opened from one device share an owner
 * in analytics even when nobody is signed in.
 */
export class AnalyticsDevice extends Context.Reference<{
  readonly id: Effect.Effect<Option.Option<string>>;
}>("@t3tools/client-runtime/platform/capabilities/AnalyticsDevice", {
  defaultValue: () => ({ id: Effect.succeedNone }),
}) {}

/**
 * The client's timeline draws history gaps. A thread whose newest turn is too long to load
 * then opens with that turn's prompt, a gap, and its latest rows.
 */
export class TimelineHistoryGaps extends Context.Reference<boolean>(
  "@t3tools/client-runtime/platform/capabilities/TimelineHistoryGaps",
  { defaultValue: () => false },
) {}

/**
 * Thread events kept outside the environment that ran them. While an environment is not
 * connected, an open thread catches up from here, so a run that ended after this client lost
 * the connection does not stay "working". Loads nothing when there is no copy.
 */
export class ThreadEventMirror extends Context.Reference<{
  /** Stream items after `afterSequence`, in order, in the environment's own sequence. */
  readonly load: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly afterSequence: number;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2ThreadStreamItem>>;
}>("@t3tools/client-runtime/platform/capabilities/ThreadEventMirror", {
  defaultValue: () => ({ load: () => Effect.succeed([]) }),
}) {}

/**
 * Another saved environment that reads and changes pull requests for one that is not connected,
 * as the same person. Trevize Cloud does this for its own sandboxes while they sleep.
 */
export class PullRequestStandIn extends Context.Reference<{
  /** The environment to ask instead, connected or not; null when nothing stands in. */
  readonly find: (environmentId: EnvironmentId) => Effect.Effect<EnvironmentId | null>;
}>("@t3tools/client-runtime/platform/capabilities/PullRequestStandIn", {
  defaultValue: () => ({ find: () => Effect.succeed(null) }),
}) {}

export class ClientPresentation extends Context.Service<
  ClientPresentation,
  {
    readonly metadata: AuthClientPresentationMetadata;
  }
>()("@t3tools/client-runtime/platform/capabilities/ClientPresentation") {}

export class PrimaryEnvironmentAuth extends Context.Service<
  PrimaryEnvironmentAuth,
  {
    readonly bearerToken: Effect.Effect<Option.Option<string>, ConnectionAttemptError>;
  }
>()("@t3tools/client-runtime/platform/capabilities/PrimaryEnvironmentAuth") {}

export class SshEnvironmentGateway extends Context.Service<
  SshEnvironmentGateway,
  {
    /**
     * With `expectedEnvironmentId`, a server that is a different machine fails
     * before its one-time pairing credential is spent.
     */
    readonly provision: (
      target: DesktopSshEnvironmentTarget,
      expectedEnvironmentId?: EnvironmentId,
    ) => Effect.Effect<ProvisionedSshEnvironment, ConnectionAttemptError>;
    /**
     * Starts or reuses the remote server for a saved connection. Returns
     * `bearerToken`, the token this client saved from an earlier pairing, while
     * the host still accepts it with the standard scopes, and pairs again only
     * when it does not, so a reconnect adds no session on the host.
     */
    readonly prepare: (input: {
      readonly connectionId: string;
      readonly expectedEnvironmentId: EnvironmentId;
      readonly target: DesktopSshEnvironmentTarget;
      readonly bearerToken?: string;
    }) => Effect.Effect<PreparedSshEnvironment, ConnectionAttemptError>;
    readonly disconnect: (
      target: DesktopSshEnvironmentTarget,
    ) => Effect.Effect<void, ConnectionAttemptError>;
  }
>()("@t3tools/client-runtime/platform/capabilities/SshEnvironmentGateway") {}
