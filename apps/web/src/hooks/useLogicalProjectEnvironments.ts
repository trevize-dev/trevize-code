import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { TrevizeCloudProjection, TrevizeCloudProjects } from "@t3tools/client-runtime/trevize";
import {
  type EnvironmentId,
  type ProjectId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useProjects } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useClientSettings } from "./useSettings";
import { useSpaceEnvironmentIds } from "../trevize/Spaces";
import { isTrevizeCloudEnvironment } from "../trevize/cloudEnvironment";
import { isManagedSandboxEnvironment, useManagedSandboxContext } from "../trevize/managedSandboxes";

export function useLogicalProjectEnvironments(
  activeProject: EnvironmentProject | null,
  scratchDraft: boolean,
): readonly EnvironmentOption[] {
  const { environments } = useEnvironments();
  const allProjects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  // A space's orchestrator and agents run in machines of their own; they are not
  // places to run a thread, unless this thread already runs there.
  const spaceEnvironmentIds = useSpaceEnvironmentIds();
  const managedSandboxContext = useManagedSandboxContext();

  if (!activeProject) return [];
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const envs: EnvironmentOption[] = [];
  const pushEnvironment = (environmentId: EnvironmentId, projectId: ProjectId | null) => {
    const environment = environmentById.get(environmentId) ?? null;
    const isManagedSandbox = isManagedSandboxEnvironment(
      environment ?? { environmentId },
      managedSandboxContext,
    );
    if (
      environmentId !== activeProject.environmentId &&
      (spaceEnvironmentIds.has(environmentId) || isManagedSandbox)
    )
      return;
    envs.push({
      cloud: isManagedSandbox || isTrevizeCloudEnvironment(environmentId),
      environmentId,
      projectId,
      label: environment?.label ?? environmentId,
      isPrimary: environmentId === primaryEnvironmentId,
      pinned: environment?.pinned === true,
      machine: resolveEnvironmentMachineKind(environment?.serverConfig ?? null),
    });
  };
  if (scratchDraft) {
    for (const environment of environments) {
      const scratchRoot = availableScratchWorkspaceRoot(
        environment.connection.phase,
        environment.serverConfig,
      );
      if (scratchRoot === null && environment.environmentId !== activeProject.environmentId)
        continue;
      const scratchProject =
        environment.environmentId === activeProject.environmentId
          ? activeProject
          : allProjects.find(
              (p) =>
                p.environmentId === environment.environmentId && isScratchProject(p, scratchRoot),
            );
      pushEnvironment(environment.environmentId, scratchProject?.id ?? null);
    }
  } else {
    const logicalKey = deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings);
    const seen = new Set<string>();
    for (const p of allProjects) {
      if (seen.has(p.environmentId)) continue;
      // Trevize: a cloud session's sandbox is a checkout of the project for that session alone,
      // not a machine to run its other threads on.
      if (p.linkedProject !== undefined && p.environmentId !== activeProject.environmentId)
        continue;
      if (deriveLogicalProjectKeyFromSettings(p, projectGroupingSettings) !== logicalKey) continue;
      seen.add(p.environmentId);
      pushEnvironment(p.environmentId, p.id);
    }
    // Grouping may keep the repository's own cloud project apart (e.g. "separate"), and the repo
    // then has no cloud offer either: Trevize Cloud stays a place to run it.
    if (!seen.has(TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID)) {
      const cloudProject = TrevizeCloudProjects.ownCloudProjectOfRepository(
        activeProject.repositoryIdentity,
        allProjects,
      );
      if (cloudProject) pushEnvironment(cloudProject.environmentId, cloudProject.id);
    }
  }
  envs.sort((a, b) => {
    const aPinned = a.pinned === true;
    const bPinned = b.pinned === true;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId);
  });
  return envs;
}
