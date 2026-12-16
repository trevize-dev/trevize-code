import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { TrevizeCloudProjection } from "@t3tools/client-runtime/trevize";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { resolveWorkView, type WorkView } from "./workView";

type OwnableProject = Pick<EnvironmentProject, "environmentId" | "id" | "repositoryIdentity">;

const CLOUD = TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;
const LAPTOP = EnvironmentId.make("laptop");
const SANDBOX = EnvironmentId.make("sandbox");

const project = (
  environmentId: EnvironmentId,
  id: string,
  repository: string | null = null,
  origin: string | null = null,
): OwnableProject => {
  const remote = (canonicalKey: string) => ({
    canonicalKey,
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: `https://${canonicalKey}`,
    },
  });
  return {
    environmentId,
    id: ProjectId.make(id),
    repositoryIdentity:
      repository === null
        ? null
        : { ...remote(repository), ...(origin === null ? {} : { origin: remote(origin) }) },
  };
};

const acme = { id: "acme-id", name: "Acme", slug: "acme" };
const beacon = { id: "beacon-id", name: "Beacon", slug: "beacon" };

const projects = [
  project(CLOUD, "acme-shop", "github.com/acme/shop"),
  project(CLOUD, "beacon-site", "github.com/beacon/site"),
  project(CLOUD, "not-described-yet", "github.com/acme/new"),
  project(SANDBOX, "agent-checkout", "github.com/me/blog"),
  project(LAPTOP, "shop", "github.com/acme/shop"),
  project(LAPTOP, "shop-fork", "github.com/acme/shop", "github.com/me/shop"),
  project(LAPTOP, "blog", "github.com/me/blog"),
  project(LAPTOP, "notes"),
];
const ownership = {
  workspaces: [acme, beacon],
  cloudProjects: { "acme-shop": acme.id, "beacon-site": beacon.id },
  sandboxes: { [SANDBOX]: beacon.id },
};
const listed = (stored: WorkView) => {
  const { projectKeys } = resolveWorkView({ stored, ownership, projects });
  return projectKeys === null ? null : [...projectKeys].sort();
};

describe("resolveWorkView", () => {
  it("lists each project under its owner, and a local checkout with the workspace's repository", () => {
    expect(listed("workspace:acme-id")).toEqual([
      "laptop:shop",
      "laptop:shop-fork",
      `${CLOUD}:acme-shop`,
    ]);
    expect(listed("workspace:beacon-id")).toEqual([
      "sandbox:agent-checkout",
      `${CLOUD}:beacon-site`,
    ]);
    // A sandbox's clone of a personal repository does not hand that repository to the workspace,
    // and a cloud project without a known workspace is never called personal.
    expect(listed("personal")).toEqual(["laptop:blog", "laptop:notes"]);
    expect(listed("all")).toBeNull();
  });

  it("shows Inbox with one workspace, adds All work and Personal with multiple places, and hides the rail with no workspace", () => {
    // Dropped workspace with multiple places falls back to All work.
    expect(
      resolveWorkView({
        stored: "workspace:acme-id",
        ownership: { ...ownership, workspaces: [beacon] },
        projects,
      }),
    ).toMatchObject({
      view: "all",
      workspace: null,
      pickable: true,
      multiplePlaces: true,
      projectKeys: null,
    });

    // One workspace and no personal projects: rail shows Inbox and that workspace only.
    expect(
      resolveWorkView({
        stored: "all",
        ownership: { ...ownership, workspaces: [acme] },
        projects: projects.slice(0, 1),
      }),
    ).toMatchObject({
      view: "workspace:acme-id",
      workspace: { id: acme.id },
      pickable: true,
      multiplePlaces: false,
      projectKeys: null,
    });
    expect(
      resolveWorkView({
        stored: "inbox",
        ownership: { ...ownership, workspaces: [acme] },
        projects: projects.slice(0, 1),
      }),
    ).toMatchObject({
      view: "inbox",
      workspace: null,
      pickable: true,
      multiplePlaces: false,
      projectKeys: null,
    });

    // No Trevize workspace: no rail, and stored Inbox falls back to All work.
    expect(
      resolveWorkView({
        stored: "inbox",
        ownership: { workspaces: [], cloudProjects: {}, sandboxes: {} },
        projects: projects.slice(-2),
      }),
    ).toMatchObject({
      view: "all",
      workspace: null,
      pickable: false,
      multiplePlaces: false,
      projectKeys: null,
    });
  });
});
