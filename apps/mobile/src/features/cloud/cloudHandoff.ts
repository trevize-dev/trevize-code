// Trevize: moving a thread to a new Trevize Cloud sandbox from the handoff sheet or an agent's
// request. The thread's handoff card shows how it goes until the move itself starts.
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CloudHandoffSandboxError,
  TrevizeApi,
  TrevizeCloudHandoff,
  TrevizeCloudProjection,
  TrevizeSpaces,
  TrevizeSync,
} from "@t3tools/client-runtime/trevize";
import type { ScopedThreadRef, ThreadHandoffOption, TurnItemId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { getMessages, msg, useGT } from "gt-react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import type { MessageResolver } from "../../i18n/messages";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProject, useThreadShell } from "../../state/entities";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { environmentProjects } from "../../state/projects";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadHandoffEnvironment } from "../../state/threadHandoff";
import { syncStateValueAtom } from "./trevize";
import { readTrevizeSettings } from "./trevizeSettingsStore";

const continueInCloud = TrevizeCloudHandoff.createContinueInCloudCommand(connectionAtomRuntime, {
  peerLinks: peerLinkEnvironment,
  threadHandoff: threadHandoffEnvironment,
  serverConfigsAtom: environmentServerConfigsAtom,
  projectsAtom: environmentProjects.projectsAtom,
});

const DEFAULT_SETTINGS = TrevizeSync.defaultTrevizeClientSettings(
  TrevizeApi.DEFAULT_TREVIZE_API_URL,
);
const storedSettingsAtom = Atom.make(readTrevizeSettings);
const settingsAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(storedSettingsAtom), () => DEFAULT_SETTINGS),
);

/** A move to Trevize Cloud of one thread, before the thread's own handoff takes over. */
export type CloudHandoffStatus =
  | { readonly _tag: "running"; readonly stage: TrevizeCloudHandoff.CloudHandoffStage }
  | { readonly _tag: "failed"; readonly message: string };

export const cloudHandoffStatusAtom = Atom.family((threadKey: string) =>
  Atom.make<CloudHandoffStatus | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`trevize:cloud-handoff:${threadKey}`),
  ),
);

const isSandboxError = Schema.is(CloudHandoffSandboxError);

const failureMessage = (m: MessageResolver, error: unknown) =>
  isSandboxError(error)
    ? error.reason === "outdated"
      ? m(msg("This sandbox runs a Trevize Code version that cannot take a moved thread."))
      : m(msg("The sandbox did not show its project in time. Try again."))
    : error instanceof Error
      ? error.message
      : m(msg("Could not move the thread."));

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
  const repository = TrevizeSpaces.githubRepositorySlug(identity);
  const settings = useAtomValue(settingsAtom);
  const sync = useAtomValue(syncStateValueAtom);
  if (thread === null || repository === null) return null;
  if (sync.managedEnvironments.has(threadRef.environmentId)) return null;
  const placement = TrevizeSpaces.describeCloudPlacement(sync, settings, [repository]);
  if (placement === null) return null;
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

/** Moves a thread to a new Trevize Cloud sandbox; `cloudHandoffStatusAtom` shows how it goes. */
export async function continueThreadInCloud(
  move: CloudHandoffMove & { readonly turnItemId?: TurnItemId },
): Promise<void> {
  const status = cloudHandoffStatusAtom(
    scopedThreadKey(move.threadRef.environmentId, move.threadRef.threadId),
  );
  appAtomRegistry.set(status, { _tag: "running", stage: "creating" });
  const result = await runAtomCommand(
    appAtomRegistry,
    continueInCloud,
    {
      ...move,
      onStage: (stage) =>
        // From the move on, the thread's own handoff shows it, as for any machine.
        appAtomRegistry.set(status, stage === "moving" ? null : { _tag: "running", stage }),
    },
    { reportFailure: false },
  );
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) {
    appAtomRegistry.set(status, null);
    return;
  }
  const m = await getMessages();
  appAtomRegistry.set(status, {
    _tag: "failed",
    message: failureMessage(m, squashAtomCommandFailure(result)),
  });
}
