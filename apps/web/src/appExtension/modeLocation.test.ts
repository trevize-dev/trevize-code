import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  WORKSPACE_ROUTE_PREFIX,
  buildWorkspaceRouteHref,
  classifyAppMode,
  createModeLocationMemory,
  isRememberedCodePathname,
  isWorkspacePathname,
  normalizeWorkspacePath,
  parseWorkspaceRouteLocation,
} from "./modeLocation";
import {
  buildProjectRouteHref,
  buildThreadRouteHref,
  createAppHostNavigation,
  resolveCloudProjectSettingsDestinations,
  resolveSettingsTargetHref,
} from "./navigation";

describe("modeLocation helpers", () => {
  it("classifies workspace and code pathnames", () => {
    expect(isWorkspacePathname(WORKSPACE_ROUTE_PREFIX)).toBe(true);
    expect(isWorkspacePathname(`${WORKSPACE_ROUTE_PREFIX}/`)).toBe(true);
    expect(isWorkspacePathname(`${WORKSPACE_ROUTE_PREFIX}/acme`)).toBe(true);
    expect(isWorkspacePathname(`${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout?tab=1#top`)).toBe(
      true,
    );
    expect(isWorkspacePathname("/workspaces")).toBe(false);
    expect(isWorkspacePathname("/env-1/thread-1")).toBe(false);

    expect(classifyAppMode(WORKSPACE_ROUTE_PREFIX)).toBe("workspace");
    expect(classifyAppMode(`${WORKSPACE_ROUTE_PREFIX}/acme/overview`)).toBe("workspace");
    expect(classifyAppMode("/")).toBe("code");
    expect(classifyAppMode("/env-1/thread-1")).toBe("code");
  });

  it("parses workspace slug and splat from workspace route pathnames", () => {
    expect(parseWorkspaceRouteLocation(WORKSPACE_ROUTE_PREFIX)).toEqual({
      workspace: null,
      splat: "",
    });
    expect(parseWorkspaceRouteLocation(`${WORKSPACE_ROUTE_PREFIX}/`)).toEqual({
      workspace: null,
      splat: "",
    });
    expect(parseWorkspaceRouteLocation(`${WORKSPACE_ROUTE_PREFIX}/acme`)).toEqual({
      workspace: "acme",
      splat: "",
    });
    expect(
      parseWorkspaceRouteLocation(`${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout?x=1`),
    ).toEqual({
      workspace: "acme",
      splat: "spaces/checkout",
    });
    expect(parseWorkspaceRouteLocation(`${WORKSPACE_ROUTE_PREFIX}/my%20org/settings`)).toEqual({
      workspace: "my org",
      splat: "settings",
    });
    expect(parseWorkspaceRouteLocation("/")).toEqual({ workspace: null, splat: "" });
  });

  it("builds and normalizes workspace paths under the single workspace prefix", () => {
    expect(buildWorkspaceRouteHref("acme")).toBe(`${WORKSPACE_ROUTE_PREFIX}/acme`);
    expect(buildWorkspaceRouteHref("acme", "spaces/checkout?view=all")).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout?view=all`,
    );
    expect(buildWorkspaceRouteHref("my org", "/settings#billing")).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/my%20org/settings#billing`,
    );

    expect(normalizeWorkspacePath()).toBe(WORKSPACE_ROUTE_PREFIX);
    expect(normalizeWorkspacePath("")).toBe(WORKSPACE_ROUTE_PREFIX);
    expect(normalizeWorkspacePath("/")).toBe(WORKSPACE_ROUTE_PREFIX);
    expect(normalizeWorkspacePath(WORKSPACE_ROUTE_PREFIX)).toBe(WORKSPACE_ROUTE_PREFIX);
    expect(normalizeWorkspacePath(`${WORKSPACE_ROUTE_PREFIX}/`)).toBe(WORKSPACE_ROUTE_PREFIX);
    expect(normalizeWorkspacePath("acme/spaces/checkout")).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout`,
    );
    expect(normalizeWorkspacePath("settings", "acme")).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/acme/settings`,
    );
    expect(normalizeWorkspacePath(`${WORKSPACE_ROUTE_PREFIX}/acme/settings#billing`)).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/acme/settings#billing`,
    );
  });

  it("excludes auth, guest, onboarding, and workspace routes from remembered Code locations", () => {
    expect(isRememberedCodePathname("/")).toBe(true);
    expect(isRememberedCodePathname("/env-1/thread-1")).toBe(true);
    expect(isRememberedCodePathname("/settings/general")).toBe(true);
    expect(isRememberedCodePathname("/pair")).toBe(false);
    expect(isRememberedCodePathname("/guest")).toBe(false);
    expect(isRememberedCodePathname("/welcome")).toBe(false);
    expect(isRememberedCodePathname("/connect")).toBe(false);
    expect(isRememberedCodePathname(WORKSPACE_ROUTE_PREFIX)).toBe(false);
    expect(isRememberedCodePathname(`${WORKSPACE_ROUTE_PREFIX}/acme/overview`)).toBe(false);
  });
});

describe("createModeLocationMemory", () => {
  it("remembers Code and workspace locations independently without clobbering on auth routes", () => {
    const memory = createModeLocationMemory();
    expect(memory.getLastLocation("code")).toBe("/");
    expect(memory.getLastLocation("workspace")).toBe(WORKSPACE_ROUTE_PREFIX);

    memory.record("/env-1/thread-42?diff=1");
    memory.record(`${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout`);
    memory.record("/pair");
    memory.record("/welcome");
    memory.record("/guest");

    expect(memory.getLastLocation("code")).toBe("/env-1/thread-42?diff=1");
    expect(memory.getLastLocation("workspace")).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout`,
    );

    expect(memory.resolveModeTarget("code")).toBe("/env-1/thread-42?diff=1");
    expect(memory.resolveModeTarget("workspace")).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/acme/spaces/checkout`,
    );
    expect(memory.resolveModeTarget("workspace", { workspace: "beacon", path: "inbox" })).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/beacon/inbox`,
    );
    expect(memory.resolveModeTarget("code", { path: "pull-requests" })).toBe("/pull-requests");
  });
});

describe("createAppHostNavigation", () => {
  it("switches modes using remembered locations and navigates with stable references", async () => {
    const visited: Array<{ readonly href: string; readonly replace?: boolean }> = [];
    const memory = createModeLocationMemory({
      codeHref: "/env-1/thread-7",
      workspaceHref: `${WORKSPACE_ROUTE_PREFIX}/acme/overview`,
    });

    const navigation = createAppHostNavigation({
      navigate: async (options) => {
        visited.push(options);
        memory.record(options.href);
      },
      memory,
      resolveProjectKey: (ref) => `logical:${ref.environmentId}:${ref.projectId}`,
    });

    await navigation.switchMode("workspace");
    await navigation.switchMode("code");
    await navigation.openWorkspace("beacon", { path: "inbox", replace: true });
    await navigation.openThread({
      environmentId: EnvironmentId.make("env/1"),
      threadId: ThreadId.make("thread 2"),
    });
    await navigation.openProject({
      environmentId: EnvironmentId.make("env-1"),
      projectId: ProjectId.make("proj-9"),
    });
    await navigation.openSettings({ kind: "workspace", workspace: "acme", path: "settings" });
    await navigation.openSettings(
      { kind: "code", path: "/settings/appearance" },
      { replace: true },
    );

    expect(visited).toEqual([
      { href: `${WORKSPACE_ROUTE_PREFIX}/acme/overview` },
      { href: "/env-1/thread-7" },
      { href: `${WORKSPACE_ROUTE_PREFIX}/beacon/inbox`, replace: true },
      { href: "/env%2F1/thread%202" },
      { href: "/projects/logical%3Aenv-1%3Aproj-9" },
      { href: `${WORKSPACE_ROUTE_PREFIX}/acme/settings` },
      { href: "/settings/appearance", replace: true },
    ]);

    expect(
      buildThreadRouteHref({
        environmentId: EnvironmentId.make("env-1"),
        threadId: ThreadId.make("t-1"),
      }),
    ).toBe("/env-1/t-1");
    expect(
      buildProjectRouteHref({
        environmentId: EnvironmentId.make("env-1"),
        projectId: ProjectId.make("p-1"),
      }),
    ).toBe("/projects/env-1%3Ap-1");
    expect(
      resolveSettingsTargetHref({
        kind: "workspace",
        workspace: "acme",
        path: "settings/members",
      }),
    ).toBe(`${WORKSPACE_ROUTE_PREFIX}/acme/settings/members`);
  });

  it("resolves cloud project settings links against the project's owning workspace and shows nothing in public builds", () => {
    const context = {
      workspaceId: "ws_beacon",
      workspaceSlug: "beacon",
      workspaceName: "Beacon",
      projectId: ProjectId.make("proj_beacon"),
      projectName: "Beacon Core",
    };

    // Public build has no extension destinations -> renders nothing extra.
    expect(resolveCloudProjectSettingsDestinations({}, context)).toEqual([]);

    const extension = {
      settingsDestinations: [
        {
          id: "pinned-other-workspace",
          label: "Acme settings",
          target: { kind: "workspace" as const, workspace: "acme", path: "settings" },
        },
        {
          id: "project-workspace",
          label: "{workspaceName} project settings",
          scope: "cloud-project" as const,
          target: {
            kind: "workspace" as const,
            path: "settings/projects/{projectId}",
          },
        },
      ],
    };

    const resolved = resolveCloudProjectSettingsDestinations(extension, context);
    expect(resolved).toEqual([
      {
        id: "project-workspace",
        label: "Beacon project settings",
        scope: "cloud-project",
        target: {
          kind: "workspace",
          workspace: "beacon",
          path: "settings/projects/proj_beacon",
        },
      },
    ]);
    expect(resolveSettingsTargetHref(resolved[0]!.target)).toBe(
      `${WORKSPACE_ROUTE_PREFIX}/beacon/settings/projects/proj_beacon`,
    );
  });
});
