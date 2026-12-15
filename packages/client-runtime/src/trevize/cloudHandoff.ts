import {
  type EnvironmentId,
  type ScopedThreadRef,
  type ServerConfig,
  type TurnItemId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentRpcInput, EnvironmentRpcTag } from "../rpc/client.ts";
import type { EnvironmentProject } from "../state/models.ts";
import { type AtomCommand, createRuntimeCommand } from "../state/runtime.ts";
import { TrevizeCloudSync } from "./sync.ts";

/** A new sandbox shows its project and config once connected, a moment after pairing. */
const SANDBOX_WAIT = "60 seconds";

type RpcTarget<Tag extends EnvironmentRpcTag> = {
  readonly environmentId: EnvironmentId;
  readonly input: EnvironmentRpcInput<Tag>;
};

/** How far a move to Trevize Cloud got, for showing while it runs. */
export type CloudHandoffStage = "creating" | "starting" | "linking" | "moving";

/** The new sandbox could not take the thread, so it was archived again. */
export class CloudHandoffSandboxError extends Schema.TaggedError<CloudHandoffSandboxError>()(
  "CloudHandoffSandboxError",
  {
    /** `not-ready`: it never showed its project; `outdated`: its server cannot import a thread. */
    reason: Schema.Literals(["not-ready", "outdated"]),
  },
) {}

export interface CloudHandoffWorkspaceOption {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface CloudHandoffProjectOption {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
}

export interface CloudHandoffDestinationInput {
  readonly workspaceId: string | null;
  readonly projectId: string | null;
  readonly workspaces: ReadonlyArray<CloudHandoffWorkspaceOption>;
  readonly projects: ReadonlyArray<CloudHandoffProjectOption>;
}

export type CloudHandoffDestinationValidation =
  | {
      readonly valid: true;
      readonly workspace: CloudHandoffWorkspaceOption;
      readonly project: CloudHandoffProjectOption;
    }
  | {
      readonly valid: false;
      readonly reason:
        | "workspace_required"
        | "workspace_unavailable"
        | "project_required"
        | "project_workspace_mismatch";
    };

/** Filters candidate cloud projects to those belonging strictly to the selected workspace. */
export function projectsForCloudHandoffWorkspace(
  projects: ReadonlyArray<CloudHandoffProjectOption>,
  workspaceId: string | null,
): ReadonlyArray<CloudHandoffProjectOption> {
  if (workspaceId === null || workspaceId.trim().length === 0) {
    return [];
  }
  return projects.filter((project) => project.workspaceId === workspaceId);
}

/**
 * Validates that a local-to-cloud thread continuation has an explicit, authorized destination
 * workspace AND a project belonging to that exact workspace. Never falls back to another workspace.
 */
export function validateCloudHandoffDestination(
  input: CloudHandoffDestinationInput,
): CloudHandoffDestinationValidation {
  const workspaceId = input.workspaceId?.trim() ?? "";
  if (workspaceId.length === 0) {
    return { valid: false, reason: "workspace_required" };
  }
  const workspace = input.workspaces.find((candidate) => candidate.id === workspaceId) ?? null;
  if (workspace === null) {
    return { valid: false, reason: "workspace_unavailable" };
  }
  const projectId = input.projectId?.trim() ?? "";
  if (projectId.length === 0) {
    return { valid: false, reason: "project_required" };
  }
  const project =
    input.projects.find(
      (candidate) => candidate.id === projectId && candidate.workspaceId === workspace.id,
    ) ?? null;
  if (project === null) {
    return { valid: false, reason: "project_workspace_mismatch" };
  }
  return { valid: true, workspace, project };
}

export interface ContinueInCloudInput {
  readonly threadRef: ScopedThreadRef;
  /** `owner/repo` on GitHub, cloned into the sandbox. */
  readonly repository: string;
  readonly repositoryKey: string | null;
  readonly title: string;
  /** Explicit destination workspace chosen by the user for cloud continuation. */
  readonly workspaceId?: string;
  /** Explicit destination project chosen by the user for cloud continuation. */
  readonly projectId?: string;
  /** The agent's request this move answers, if any. */
  readonly turnItemId?: TurnItemId;
  readonly onStage?: (stage: CloudHandoffStage) => void;
}

/**
 * Moves a thread to a new Trevize Cloud sandbox: starts one for its repository, links the
 * thread's environment to it, then moves the thread as to any linked machine. A sandbox that
 * never received the thread is archived again; one that failed only the move stays linked, so
 * the move can be tried again from the thread.
 */
export function createContinueInCloudCommand<R, E, LinkA, LinkE, StartA, StartE>(
  runtime: Atom.AtomRuntime<TrevizeCloudSync | R, E>,
  atoms: {
    readonly peerLinks: {
      readonly link: AtomCommand<RpcTarget<typeof WS_METHODS.peerLinksLink>, LinkA, LinkE>;
    };
    readonly threadHandoff: {
      readonly start: AtomCommand<RpcTarget<typeof WS_METHODS.threadHandoffStart>, StartA, StartE>;
    };
    readonly serverConfigsAtom: Atom.Atom<
      ReadonlyMap<
        EnvironmentId,
        { readonly environment: Pick<ServerConfig["environment"], "capabilities"> }
      >
    >;
    readonly projectsAtom: Atom.Atom<ReadonlyArray<EnvironmentProject>>;
  },
) {
  /** The sandbox's config and the project the thread moves into: one of its repository, else its only one. */
  const sandboxAtom = (environmentId: EnvironmentId, repositoryKey: string | null) =>
    Atom.make((get) => {
      const config = get(atoms.serverConfigsAtom).get(environmentId);
      const projects = get(atoms.projectsAtom).filter(
        (project) => project.environmentId === environmentId && project.isScratch !== true,
      );
      const project =
        projects.find(
          (candidate) => candidate.repositoryIdentity?.canonicalKey === repositoryKey,
        ) ?? (projects.length === 1 ? projects[0] : undefined);
      return config === undefined || project === undefined ? null : { config, project };
    });

  return createRuntimeCommand(runtime, {
    label: "trevize:continue-in-cloud",
    concurrency: {
      mode: "singleFlight",
      key: (input: ContinueInCloudInput) =>
        JSON.stringify([input.threadRef.environmentId, input.threadRef.threadId]),
    },
    execute: Effect.fn("TrevizeCloudHandoff.continueInCloud")(function* (
      input: ContinueInCloudInput,
      registry: AtomRegistry.AtomRegistry,
    ) {
      const sync = yield* TrevizeCloudSync;
      const target = yield* sync.prepareHandoff({
        repository: input.repository,
        title: input.title,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
        onPhase: (phase) => input.onStage?.(phase),
      });

      const project = yield* Effect.gen(function* () {
        const arrived = yield* AtomRegistry.toStream(
          registry,
          sandboxAtom(target.environmentId, input.repositoryKey),
        ).pipe(
          Stream.filter((value) => value !== null),
          Stream.runHead,
          Effect.timeoutOption(SANDBOX_WAIT),
          Effect.map(Option.flatten),
        );
        if (Option.isNone(arrived)) {
          return yield* new CloudHandoffSandboxError({ reason: "not-ready" });
        }
        const { config, project } = arrived.value;
        if (config.environment.capabilities.threadImport !== true) {
          return yield* new CloudHandoffSandboxError({ reason: "outdated" });
        }
        input.onStage?.("linking");
        yield* atoms.peerLinks.link.run(registry, {
          environmentId: input.threadRef.environmentId,
          input: {
            url: target.url,
            pairingCode: target.pairingCode,
            access: "full-access",
            expectedEnvironmentId: target.environmentId,
            expectedLabel: target.label,
          },
        });
        return project;
      }).pipe(Effect.onError(() => sync.archiveSession(target.environmentId).pipe(Effect.ignore)));

      input.onStage?.("moving");
      return yield* atoms.threadHandoff.start.run(registry, {
        environmentId: input.threadRef.environmentId,
        input: {
          threadId: input.threadRef.threadId,
          environmentId: target.environmentId,
          projectId: project.id,
          ...(input.turnItemId === undefined ? {} : { turnItemId: input.turnItemId }),
        },
      });
    }),
  });
}
