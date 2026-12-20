import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { TrevizeCloudProjects } from "@t3tools/client-runtime/trevize";
import { useGT, useMessages } from "gt-react";

import { isTrevizeCloudEnvironment } from "./cloudEnvironment";
import { openTrevizePage, useTrevizeClientSettings } from "./cloudSessions";
import { addCloudProject, syncStateValueAtom } from "./commands";
import { readStoredTrevizeSettings } from "./settingsStore";

import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProjects, useProjects } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";

export type LocalProjectCloudOffer = TrevizeCloudProjects.LocalProjectCloudOffer;

type OfferedProject = Pick<EnvironmentProject, "environmentId" | "repositoryIdentity">;

/** The repositories that are a Trevize Cloud project by themselves. */
function cloudRepositoryKeys(projects: ReadonlyArray<EnvironmentProject>): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const project of projects) {
    if (
      isTrevizeCloudEnvironment(project.environmentId) &&
      project.archivedAt == null &&
      (project.trackedFolders?.length ?? 0) === 0 &&
      project.repositoryIdentity
    ) {
      keys.add(project.repositoryIdentity.canonicalKey.toLowerCase());
    }
  }
  return keys;
}

function offer(
  project: OfferedProject | null | undefined,
  sync: Parameters<typeof TrevizeCloudProjects.localProjectCloudOffer>[0]["sync"],
  settings: Parameters<typeof TrevizeCloudProjects.localProjectCloudOffer>[0]["settings"],
  projects: ReadonlyArray<EnvironmentProject>,
): LocalProjectCloudOffer | null {
  if (!project || isTrevizeCloudEnvironment(project.environmentId)) return null;
  return TrevizeCloudProjects.localProjectCloudOffer({
    sync,
    settings,
    repositoryIdentity: project.repositoryIdentity,
    cloudRepositoryKeys: cloudRepositoryKeys(projects),
  });
}

/**
 * How this project on a machine becomes a Trevize Cloud project, as of now: null when it cannot,
 * or when its repository is one already. For menus built when they open.
 */
export function readLocalProjectCloudOffer(
  project: OfferedProject | null | undefined,
): LocalProjectCloudOffer | null {
  return offer(
    project,
    appAtomRegistry.get(syncStateValueAtom),
    readStoredTrevizeSettings(),
    readProjects(),
  );
}

/** `readLocalProjectCloudOffer`, kept current while rendered. */
export function useLocalProjectCloudOffer(
  project: OfferedProject | null | undefined,
): LocalProjectCloudOffer | null {
  return offer(
    project,
    useAtomValue(syncStateValueAtom),
    useTrevizeClientSettings(),
    useProjects(),
  );
}

/**
 * Takes up an offer: adds the project's repository as a cloud project in the workspace that has
 * it, where it joins the project it came from in the sidebar, or opens the Trevize page that
 * connects the repository first.
 */
export function useAddLocalProjectToCloud(): (offer: LocalProjectCloudOffer) => Promise<void> {
  const m = useMessages();
  const gt = useGT();
  const add = useAtomCommand(addCloudProject, { reportFailure: false });
  return async (taken) => {
    if (taken._tag === "Connect") {
      openTrevizePage(taken.connectUrl);
      return;
    }
    const added = await add({
      workspaceId: taken.workspaceId,
      repositories: [taken.repository],
    });
    if (added._tag === "Failure") {
      if (isAtomCommandInterrupted(added)) return;
      toastManager.add({
        type: "error",
        title: gt`Could not add to Trevize Cloud`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(added), m) ?? gt`An error occurred.`,
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: added.value.created ? gt`Added to Trevize Cloud` : gt`Already on Trevize Cloud`,
      description:
        taken.workspaceName === null
          ? gt`${{ repository: taken.repository }} is a cloud project.`
          : gt`${{ repository: taken.repository }} is a cloud project in ${{ workspace: taken.workspaceName }}.`,
    });
  };
}
