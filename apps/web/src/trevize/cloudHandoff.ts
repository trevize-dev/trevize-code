import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  TrevizeCloudHandoff,
  TrevizeCloudProjection,
  TrevizeSpaces,
} from "@t3tools/client-runtime/trevize";
import type { ScopedThreadRef, ThreadHandoffOption, TurnItemId } from "@t3tools/contracts";
import { msg, useGT } from "gt-react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useProject, useThreadShell } from "~/state/entities";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { environmentPresentations } from "~/state/presentation";
import { environmentProjects } from "~/state/projects";
import { threadHandoffEnvironment } from "~/state/threadHandoff";
import { connectionAtomRuntime } from "../connection/runtime";

import { useCloudProjectWorkspaces } from "./cloudEnvironment";
import { useCloudSessionPlacement } from "./cloudSessions";
import { syncStateValueAtom } from "./commands";

const continueInCloud = TrevizeCloudHandoff.createContinueInCloudCommand(connectionAtomRuntime, {
  peerLinks: peerLinkEnvironment,
  threadHandoff: threadHandoffEnvironment,
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
  projectsAtom: environmentProjects.projectsAtom,
});

const failureMessage = (error: unknown) =>
  TrevizeCloudHandoff.resolveCloudHandoffError(error, m).message;

export type CloudHandoffMove = Omit<TrevizeCloudHandoff.ContinueInCloudInput, "onStage">;

/**
 * Trevize Cloud as one more machine to move a thread to: a new sandbox for its GitHub
 * repository. Null when the thread cannot go there: signed out of Trevize, no GitHub remote
 * (unless `includeUnavailableReason` is set for explicit cloud-continuation entry points),
 * or already in a sandbox.
 */
export function useCloudHandoffOption(
  threadRef: ScopedThreadRef,
  options?: { readonly includeUnavailableReason?: boolean },
) {
  const gt = useGT();
  const thread = useThreadShell(threadRef);
  const project = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const identity = project?.repositoryIdentity;
  const placement = useCloudSessionPlacement(identity);
  const syncState = useAtomValue(syncStateValueAtom);
  const cloudProjectWorkspaces = useCloudProjectWorkspaces();
  const inSandbox = syncState.managedEnvironments.has(threadRef.environmentId);
  const repository = TrevizeSpaces.githubRepositorySlug(identity);

  if (thread === null || inSandbox) return null;

  const workspacesById = new Map<string, TrevizeCloudHandoff.CloudHandoffWorkspaceOption>();
  for (const workspace of syncState.workspaces) {
    workspacesById.set(workspace.id, {
      id: workspace.id,
      slug: workspace.slug,
      name: workspace.name,
    });
  }
  const cloudProjects: Array<TrevizeCloudHandoff.CloudHandoffProjectOption> = [];
  for (const info of cloudProjectWorkspaces.values()) {
    if (!workspacesById.has(info.workspaceId)) {
      workspacesById.set(info.workspaceId, {
        id: info.workspaceId,
        slug: info.workspaceSlug,
        name: info.workspaceName,
      });
    }
    cloudProjects.push({
      id: info.ref.projectId,
      workspaceId: info.workspaceId,
      name: info.projectName,
    });
  }
  const workspaces = [...workspacesById.values()];

  if (!syncState.signedIn) {
    if (!options?.includeUnavailableReason) return null;
    const option: ThreadHandoffOption = {
      environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
      label: gt`Trevize Cloud`,
      projectId: null,
      reason: gt`Sign in to Trevize in Settings to continue this thread in the cloud.`,
    };
    return {
      option,
      connectUrl: null,
      move: null,
      workspaces,
      projects: cloudProjects,
    };
  }

  if (repository === null) {
    if (!options?.includeUnavailableReason) return null;
    const option: ThreadHandoffOption = {
      environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
      label: gt`Trevize Cloud`,
      projectId: null,
      reason: gt`Connect a GitHub remote to continue this local thread in Trevize Cloud.`,
    };
    return {
      option,
      connectUrl: null,
      move: null,
      workspaces,
      projects: cloudProjects,
    };
  }

  if (placement === null) return null;
  const option: ThreadHandoffOption = {
    environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
    label: gt`Trevize Cloud`,
    projectId: null,
    reason:
      placement.status === "not-connected" ? gt`Trevize cannot clone ${{ repository }} yet.` : null,
  };
  const move: CloudHandoffMove = {
    threadRef,
    repository,
    repositoryKey: identity?.canonicalKey ?? null,
    title: thread.title,
  };
  return {
    option,
    connectUrl: placement.connectUrl,
    move,
    workspaces,
    projects: cloudProjects,
  };
}

export interface ContinueThreadInCloudOptions {
  /** Called once Trevize accepts the destination environment and starts booting it. */
  readonly onAccepted?: () => void;
  /** Called when destination creation fails before booting (e.g. HTTP 400 mismatch or 403). */
  readonly onRejected?: (error: unknown) => void;
}

/**
 * Moves a thread to a new Trevize Cloud sandbox, with a toast while the sandbox starts. Once
 * the move itself starts, the thread's own notice shows it, as for any machine.
 */
export async function continueThreadInCloud(
  move: CloudHandoffMove & { readonly turnItemId?: TurnItemId },
  options?: ContinueThreadInCloudOptions,
): Promise<void> {
  const showCreatingToast = options?.onRejected === undefined;
  let accepted = false;
  let toastId: string | null = showCreatingToast
    ? toastManager.add(
        stackedThreadToast({
          type: "loading",
          title: m(msg("Moving the thread to Trevize Cloud")),
          description: m(msg("Creating a sandbox…")),
          timeout: 0,
          data: { hideCopyButton: true },
        }),
      )
    : null;
  const describe = (description: string) => {
    if (toastId !== null) {
      toastManager.update(toastId, { description });
      return;
    }
    toastId = toastManager.add(
      stackedThreadToast({
        type: "loading",
        title: m(msg("Moving the thread to Trevize Cloud")),
        description,
        timeout: 0,
        data: { hideCopyButton: true },
      }),
    );
  };

  const result = await runAtomCommand(
    appAtomRegistry,
    continueInCloud,
    {
      ...move,
      onStage: (stage) => {
        if (stage === "starting") {
          if (!accepted) {
            accepted = true;
            options?.onAccepted?.();
          }
          describe(m(msg("Starting the sandbox. This can take a few minutes.")));
        } else if (stage === "linking") {
          if (!accepted) {
            accepted = true;
            options?.onAccepted?.();
          }
          describe(m(msg("Linking the sandbox…")));
        } else if (stage === "moving") {
          if (!accepted) {
            accepted = true;
            options?.onAccepted?.();
          }
          if (toastId !== null) {
            toastManager.close(toastId);
            toastId = null;
          }
        }
      },
    },
    { reportFailure: false },
  );
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) {
    if (toastId !== null) toastManager.close(toastId);
    if (!accepted && result._tag === "Success") {
      accepted = true;
      options?.onAccepted?.();
    }
    return;
  }
  const failure = squashAtomCommandFailure(result);
  if (!accepted && options?.onRejected !== undefined) {
    if (toastId !== null) toastManager.close(toastId);
    options.onRejected(failure);
    return;
  }
  const description = failureMessage(failure);
  const failed = stackedThreadToast({
    type: "error",
    title: m(msg("Could not move the thread to Trevize Cloud")),
    description,
    timeout: 10_000,
  });
  if (toastId === null) toastManager.add(failed);
  else toastManager.update(toastId, failed);
}
