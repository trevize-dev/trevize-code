import type { TrevizeApi } from "@t3tools/client-runtime/trevize";

type ProjectRepository = TrevizeApi.TrevizeProjectRepository;

/** `owner/repo` when Trevize sent it, else the Trevize repository id. */
export function cloudProjectRepositoryLabel(repository: ProjectRepository): string {
  return repository.fullName?.trim() || repository.repositoryId;
}

/** Workspace repositories the project does not have yet, by name. */
export function addableCloudProjectRepositories(
  current: ReadonlyArray<ProjectRepository>,
  workspaceRepositories: ReadonlyArray<TrevizeApi.TrevizeRepository>,
): ReadonlyArray<TrevizeApi.TrevizeRepository> {
  const taken = new Set(
    current.flatMap((repository) =>
      repository.fullName ? [repository.fullName.toLowerCase()] : [],
    ),
  );
  return workspaceRepositories
    .filter((repository) => !taken.has(repository.fullName.toLowerCase()))
    .toSorted((a, b) => a.fullName.localeCompare(b.fullName));
}

/** The project's repositories plus `fullNames`, which Trevize resolves by name. */
export function withAddedCloudProjectRepositories(
  current: ReadonlyArray<ProjectRepository>,
  fullNames: ReadonlyArray<string>,
): ReadonlyArray<ProjectRepository> {
  return [
    ...current,
    ...fullNames.map((fullName) => ({ repositoryId: fullName, folder: null, fullName })),
  ];
}

export function withoutCloudProjectRepository(
  current: ReadonlyArray<ProjectRepository>,
  repositoryId: string,
): ReadonlyArray<ProjectRepository> {
  return current.filter((repository) => repository.repositoryId !== repositoryId);
}
