import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { environmentPresentations } from "~/state/presentation";
import { environmentProjects } from "~/state/projects";
import { threadHandoffEnvironment } from "~/state/threadHandoff";
import { waitForAtomValue } from "~/state/waitForAtomValue";

import { archiveSession, prepareCloudHandoff } from "./commands";

/** A new sandbox shows its project and config once connected, a moment after pairing. */
const SANDBOX_WAIT_MS = 60_000;

/**
 * The connected sandbox's config and the project the thread moves into there: one of its
 * repository, else its only one. Null until both arrived.
 */
const sandboxAtom = (environmentId: EnvironmentId, repositoryKey: string | null) =>
  Atom.make((get) => {
    const config = get(environmentPresentations.serverConfigsAtom).get(environmentId);
    const projects = get(environmentProjects.projectsAtom).filter(
      (project) => project.environmentId === environmentId && project.isScratch !== true,
    );
    const project =
      projects.find((candidate) => candidate.repositoryIdentity?.canonicalKey === repositoryKey) ??
      (projects.length === 1 ? projects[0] : undefined);
    return config === undefined || project === undefined ? null : { config, project };
  });

const failureMessage = (error: unknown) => (error instanceof Error ? error.message : undefined);

/**
 * Moves a thread to a new Trevize Cloud sandbox: starts one for its repository, links this
 * thread's environment to it, then moves the thread as to any linked machine. A sandbox that
 * never received the thread is archived again.
 */
export async function continueThreadInCloud(input: {
  readonly threadRef: ScopedThreadRef;
  /** `owner/repo` on GitHub. */
  readonly repository: string;
  readonly repositoryKey: string | null;
  readonly title: string;
}): Promise<void> {
  const toastId = toastManager.add(
    stackedThreadToast({
      type: "loading",
      title: m(msg("Moving the thread to Trevize Cloud")),
      description: m(msg("Creating a sandbox…")),
      timeout: 0,
      data: { hideCopyButton: true },
    }),
  );
  const fail = (description: string | undefined) =>
    toastManager.update(
      toastId,
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not move the thread to Trevize Cloud")),
        ...(description === undefined ? {} : { description }),
        timeout: 10_000,
      }),
    );

  const prepared = await runAtomCommand(
    appAtomRegistry,
    prepareCloudHandoff,
    {
      repository: input.repository,
      title: input.title,
      onPhase: (phase) => {
        if (phase === "starting") {
          toastManager.update(toastId, {
            description: m(msg("Starting the sandbox. This can take a few minutes.")),
          });
        }
      },
    },
    { reportFailure: false },
  );
  if (prepared._tag === "Failure") {
    if (isAtomCommandInterrupted(prepared)) toastManager.close(toastId);
    else fail(failureMessage(squashAtomCommandFailure(prepared)));
    return;
  }
  const target = prepared.value;
  const discard = (description: string | undefined) => {
    fail(description);
    void runAtomCommand(appAtomRegistry, archiveSession, target.environmentId, {
      reportFailure: false,
    });
  };

  const sandbox = sandboxAtom(target.environmentId, input.repositoryKey);
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: sandbox,
    predicate: (value) => value !== null,
    timeoutMs: SANDBOX_WAIT_MS,
  });
  const arrived = appAtomRegistry.get(sandbox);
  if (arrived === null) {
    discard(m(msg("The sandbox did not show its project in time. Try again.")));
    return;
  }
  const { config, project } = arrived;
  if (config.environment.capabilities.threadImport !== true) {
    discard(m(msg("This sandbox runs a Trevize Code version that cannot take a moved thread.")));
    return;
  }

  toastManager.update(toastId, { description: m(msg("Linking the sandbox…")) });
  const linked = await runAtomCommand(
    appAtomRegistry,
    peerLinkEnvironment.link,
    {
      environmentId: input.threadRef.environmentId,
      input: {
        url: target.url,
        pairingCode: target.pairingCode,
        access: "full-access",
        expectedEnvironmentId: target.environmentId,
        expectedLabel: target.label,
      },
    },
    { reportFailure: false },
  );
  if (linked._tag === "Failure") {
    discard(failureMessage(squashAtomCommandFailure(linked)));
    return;
  }

  // From here the thread's own notice shows the move, as for any machine.
  toastManager.close(toastId);
  const started = await runAtomCommand(
    appAtomRegistry,
    threadHandoffEnvironment.start,
    {
      environmentId: input.threadRef.environmentId,
      input: {
        threadId: input.threadRef.threadId,
        environmentId: target.environmentId,
        projectId: project.id,
      },
    },
    { reportFailure: false },
  );
  if (started._tag === "Failure" && !isAtomCommandInterrupted(started)) {
    // The sandbox stays linked, so the move can be tried again from the thread.
    const description = failureMessage(squashAtomCommandFailure(started));
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not move the thread to Trevize Cloud")),
        ...(description === undefined ? {} : { description }),
      }),
    );
  }
}
