import type { EnvironmentId, RepositoryIdentity } from "@t3tools/contracts";

import type { TrevizeProject, TrevizeRepository, TrevizeWorkspace } from "./api.ts";
import { TREVIZE_CLOUD_ENVIRONMENT_ID } from "./cloudProjection.ts";
import { connectRepositoriesUrl, githubRepositorySlug, placeRepositories } from "./spaces.ts";
import type { TrevizeClientSettings, TrevizeCloudSyncState } from "./sync.ts";

/** How a repository identity names a GitHub repository Trevize has connected. */
export function cloudRepositoryKey(fullName: string): string {
  return `github.com/${fullName.trim().toLowerCase()}`;
}

/** The name Trevize itself gives a project of these repositories (`owner/repo` names). */
export function cloudProjectName(repositories: ReadonlyArray<string>): string {
  return repositories
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
    .sort()
    .join(", ")
    .slice(0, 255);
}

/**
 * `names` as the workspace's connected repositories spell them. A name taken from a Git remote
 * is lower-cased; a name the workspace does not list stays as given.
 */
export function connectedRepositoryNames(
  names: ReadonlyArray<string>,
  connected: ReadonlyArray<Pick<TrevizeRepository, "fullName">>,
): ReadonlyArray<string> {
  const spelled = new Map(
    connected.map((repository) => [repository.fullName.toLowerCase(), repository.fullName]),
  );
  return names.map((name) => spelled.get(name.trim().toLowerCase()) ?? name);
}

const repositorySetKey = (repositories: ReadonlyArray<string>) =>
  [...new Set(repositories.map((name) => name.trim().toLowerCase()))].sort().join("\n");

/**
 * The live project made of exactly these repositories (`owner/repo` names), which adding them
 * again opens. A project with one more or one fewer repository is a different project. Older
 * Trevize servers do not name a project's repositories, so their projects never match.
 */
export function findCloudProject(
  projects: ReadonlyArray<TrevizeProject>,
  repositories: ReadonlyArray<string>,
): TrevizeProject | null {
  const wanted = repositorySetKey(repositories);
  if (wanted.length === 0) return null;
  return (
    projects.find((project) => {
      if (project.archivedAt != null) return false;
      const names = project.repositories.flatMap((repository) => repository.fullName ?? []);
      return names.length === project.repositories.length && repositorySetKey(names) === wanted;
    }) ?? null
  );
}

/** A workspace with what a cloud project can be added from, and the projects it has. */
export interface CloudWorkspaceSources {
  readonly workspace: TrevizeWorkspace;
  /** Null when the workspace's repositories could not be listed. */
  readonly repositories: ReadonlyArray<TrevizeRepository> | null;
  readonly projects: ReadonlyArray<TrevizeProject>;
}

export interface CloudRepositoryChoice {
  readonly fullName: string;
  readonly private: boolean;
  /** The project made of this repository alone, which choosing it opens instead of adding another. */
  readonly projectId: string | null;
}

export interface CloudWorkspaceChoices {
  readonly workspace: TrevizeWorkspace;
  /** Null when the workspace's repositories could not be listed. */
  readonly repositories: ReadonlyArray<CloudRepositoryChoice> | null;
}

/** The repositories a cloud project can be added from, per workspace, by name. */
export function cloudProjectChoices(
  sources: ReadonlyArray<CloudWorkspaceSources>,
): ReadonlyArray<CloudWorkspaceChoices> {
  return sources.map(({ workspace, repositories, projects }) => ({
    workspace,
    repositories:
      repositories === null
        ? null
        : repositories
            .map((repository) => ({
              fullName: repository.fullName,
              private: repository.private,
              projectId: findCloudProject(projects, [repository.fullName])?.id ?? null,
            }))
            .sort((left, right) => left.fullName.localeCompare(right.fullName)),
  }));
}

/** What adding a project on a machine to Trevize Cloud takes. */
export type LocalProjectCloudOffer =
  | {
      readonly _tag: "Add";
      /** `owner/repo`. */
      readonly repository: string;
      readonly workspaceId: string;
      /** Named only when the user has several workspaces. */
      readonly workspaceName: string | null;
    }
  | {
      /** No workspace has the repository; it is connected on this Trevize page first. */
      readonly _tag: "Connect";
      readonly repository: string;
      readonly connectUrl: string;
    };

/**
 * How a project on a machine becomes a Trevize Cloud project: null when signed out, when it has
 * no GitHub repository, when that repository already has a cloud project of its own, or while it
 * is not known which workspace has the repository.
 */
export function localProjectCloudOffer(input: {
  readonly sync: Pick<
    TrevizeCloudSyncState,
    "signedIn" | "spaceWorkspaceIds" | "connectedRepositories" | "workspaces"
  >;
  readonly settings: Pick<TrevizeClientSettings, "baseUrl" | "workspaceId">;
  readonly repositoryIdentity: RepositoryIdentity | null | undefined;
  /** `cloudRepositoryKey` of every repository that is a cloud project by itself. */
  readonly cloudRepositoryKeys: ReadonlySet<string>;
}): LocalProjectCloudOffer | null {
  if (!input.sync.signedIn) return null;
  const repository = githubRepositorySlug(input.repositoryIdentity);
  if (repository === null || input.cloudRepositoryKeys.has(cloudRepositoryKey(repository))) {
    return null;
  }
  const placement = placeRepositories({
    preferredWorkspaceId: input.settings.workspaceId,
    spaceWorkspaceIds: input.sync.spaceWorkspaceIds,
    connectedRepositories: input.sync.connectedRepositories,
    repositoryIds: [repository],
  });
  // Where a listing failed, the repository may be connected nowhere; offer once that is known.
  if (placement === null || placement._tag === "Unknown") return null;
  const workspace = input.sync.workspaces.find(
    (candidate) => candidate.id === placement.workspaceId,
  );
  if (placement._tag === "NotConnected") {
    return workspace === undefined
      ? null
      : {
          _tag: "Connect",
          repository,
          connectUrl: connectRepositoriesUrl(input.settings.baseUrl, workspace.slug),
        };
  }
  return {
    _tag: "Add",
    repository,
    workspaceId: placement.workspaceId,
    workspaceName: input.sync.spaceWorkspaceIds.length > 1 ? (workspace?.name ?? null) : null,
  };
}

/** What `ownCloudProjectOfRepository` reads of a listed project. */
export interface ListedProjectForCloudMatch {
  readonly environmentId: EnvironmentId;
  readonly archivedAt?: string | null | undefined;
  readonly trackedFolders?: ReadonlyArray<unknown> | undefined;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  readonly linkedProject?: unknown;
}

/**
 * The listed Trevize Cloud project made of this repository alone, if there is one: the project a
 * draft of the repository moves to when it runs on Trevize Cloud. A multi-repo project, an archived
 * one, or a cloud session's own sandbox checkout never counts.
 */
export function ownCloudProjectOfRepository<P extends ListedProjectForCloudMatch>(
  repositoryIdentity: RepositoryIdentity | null | undefined,
  projects: ReadonlyArray<P>,
): P | null {
  const key = repositoryIdentity?.canonicalKey.toLowerCase();
  if (!key) return null;
  return (
    projects.find(
      (project) =>
        project.environmentId === TREVIZE_CLOUD_ENVIRONMENT_ID &&
        project.archivedAt == null &&
        (project.trackedFolders?.length ?? 0) === 0 &&
        project.linkedProject === undefined &&
        project.repositoryIdentity?.canonicalKey.toLowerCase() === key,
    ) ?? null
  );
}
