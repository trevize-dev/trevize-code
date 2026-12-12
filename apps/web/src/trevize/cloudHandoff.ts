import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CloudHandoffSandboxError,
  TrevizeCloudHandoff,
  TrevizeCloudProjection,
  TrevizeSpaces,
} from "@t3tools/client-runtime/trevize";
import type { ScopedThreadRef, ThreadHandoffOption, TurnItemId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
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

import { useCloudSessionPlacement } from "./cloudSessions";
import { syncStateValueAtom } from "./commands";

const continueInCloud = TrevizeCloudHandoff.createContinueInCloudCommand(connectionAtomRuntime, {
  peerLinks: peerLinkEnvironment,
  threadHandoff: threadHandoffEnvironment,
  serverConfigsAtom: environmentPresentations.serverConfigsAtom,
  projectsAtom: environmentProjects.projectsAtom,
});

const isSandboxError = Schema.is(CloudHandoffSandboxError);

const failureMessage = (error: unknown) => {
  if (isSandboxError(error)) {
    return error.reason === "outdated"
      ? m(msg("This sandbox runs a Trevize Code version that cannot take a moved thread."))
      : m(msg("The sandbox did not show its project in time. Try again."));
  }
  return error instanceof Error ? error.message : undefined;
};

export type CloudHandoffMove = Omit<TrevizeCloudHandoff.ContinueInCloudInput, "onStage">;

/**
 * Trevize Cloud as one more machine to move a thread to: a new sandbox for its GitHub
 * repository. Null when the thread cannot go there: signed out of Trevize, no GitHub remote,
 * or already in a sandbox.
 */
export function useCloudHandoffOption(threadRef: ScopedThreadRef) {
  const gt = useGT();
  const thread = useThreadShell(threadRef);
  const project = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const identity = project?.repositoryIdentity;
  const placement = useCloudSessionPlacement(identity);
  const inSandbox = useAtomValue(syncStateValueAtom).managedEnvironments.has(
    threadRef.environmentId,
  );
  const repository = TrevizeSpaces.githubRepositorySlug(identity);
  if (thread === null || placement === null || repository === null || inSandbox) return null;
  const workspace = placement.workspaceName;
  const option: ThreadHandoffOption = {
    environmentId: TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID,
    label: workspace === null ? gt`Trevize Cloud` : gt`Trevize Cloud · ${{ workspace }}`,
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
  return { option, connectUrl: placement.connectUrl, move };
}

/**
 * Moves a thread to a new Trevize Cloud sandbox, with a toast while the sandbox starts. Once
 * the move itself starts, the thread's own notice shows it, as for any machine.
 */
export async function continueThreadInCloud(
  move: CloudHandoffMove & { readonly turnItemId?: TurnItemId },
): Promise<void> {
  let toastId: string | null = toastManager.add(
    stackedThreadToast({
      type: "loading",
      title: m(msg("Moving the thread to Trevize Cloud")),
      description: m(msg("Creating a sandbox…")),
      timeout: 0,
      data: { hideCopyButton: true },
    }),
  );
  const describe = (description: string) => {
    if (toastId !== null) toastManager.update(toastId, { description });
  };

  const result = await runAtomCommand(
    appAtomRegistry,
    continueInCloud,
    {
      ...move,
      onStage: (stage) => {
        if (stage === "starting") {
          describe(m(msg("Starting the sandbox. This can take a few minutes.")));
        } else if (stage === "linking") {
          describe(m(msg("Linking the sandbox…")));
        } else if (stage === "moving" && toastId !== null) {
          toastManager.close(toastId);
          toastId = null;
        }
      },
    },
    { reportFailure: false },
  );
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) {
    if (toastId !== null) toastManager.close(toastId);
    return;
  }
  const description = failureMessage(squashAtomCommandFailure(result));
  const failed = stackedThreadToast({
    type: "error",
    title: m(msg("Could not move the thread to Trevize Cloud")),
    ...(description === undefined ? {} : { description }),
    timeout: 10_000,
  });
  if (toastId === null) toastManager.add(failed);
  else toastManager.update(toastId, failed);
}
