import { describe, expect, it } from "vite-plus/test";

import {
  addableCloudProjectRepositories,
  cloudProjectRepositoryLabel,
  withAddedCloudProjectRepositories,
  withoutCloudProjectRepository,
} from "./CloudProjectRepositoriesSettings.logic";

const workspaceRepo = (id: number, fullName: string) => ({
  id,
  name: fullName.split("/")[1] ?? fullName,
  fullName,
  private: true,
});

describe("cloud project repositories", () => {
  const current = [
    { repositoryId: "repo_web", folder: null, fullName: "Acme/Web" },
    { repositoryId: "repo_old", folder: "old" },
  ];

  it("labels a repository by name, falling back to its id", () => {
    expect(current.map(cloudProjectRepositoryLabel)).toEqual(["Acme/Web", "repo_old"]);
  });

  it("offers workspace repositories the project lacks, sorted by name", () => {
    expect(
      addableCloudProjectRepositories(current, [
        workspaceRepo(3, "acme/web"),
        workspaceRepo(2, "acme/zeta"),
        workspaceRepo(1, "acme/api"),
      ]).map((repository) => repository.fullName),
    ).toEqual(["acme/api", "acme/zeta"]);
  });

  it("adds by name and removes by id, keeping the others' folders", () => {
    const added = withAddedCloudProjectRepositories(current, ["acme/api"]);
    expect(added.at(-1)).toEqual({ repositoryId: "acme/api", folder: null, fullName: "acme/api" });
    expect(withoutCloudProjectRepository(added, "repo_web")).toEqual([
      { repositoryId: "repo_old", folder: "old" },
      { repositoryId: "acme/api", folder: null, fullName: "acme/api" },
    ]);
  });
});
