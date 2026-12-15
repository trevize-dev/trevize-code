import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { useEffect } from "react";

import type {
  AppExtension,
  AppExtensionFactory,
  AppExtensionShellProps,
  AppExtensionWorkspaceRouteProps,
  AppHostServices,
} from "../../src/appExtension/types";

const DEFAULT_FIXTURE_WORKSPACE = "acme";

export const TEST_EXTENSION_PROJECT_ID = ProjectId.make("project-fixture");

const TEST_EXTENSION_THREAD_REF = {
  environmentId: EnvironmentId.make("env-fixture"),
  threadId: ThreadId.make("thread-fixture"),
};

const TEST_EXTENSION_PROJECT_REF = {
  environmentId: EnvironmentId.make("env-fixture"),
  projectId: TEST_EXTENSION_PROJECT_ID,
};

export const createAppExtension: AppExtensionFactory = (
  hostServices: AppHostServices,
): AppExtension => {
  // Proves extensions can define atoms on the shared host runtime without importing host internals.
  const fixtureRuntimeProbeAtom = hostServices.connectionAtomRuntime.atom(
    Effect.sync(() => hostServices.getCloudConnectionSettings().cloudServerUrl),
  );

  function TestExtensionShell({ host, children }: AppExtensionShellProps) {
    const cloudSettings = hostServices.getCloudConnectionSettings();
    const authenticatedUserId = hostServices.getAuthenticatedUserId();
    return (
      <div
        data-testid="test-extension-shell"
        data-mode={host.mode}
        data-pathname={host.pathname}
        data-workspace={host.workspace ?? ""}
        data-cloud-server-url={cloudSettings.cloudServerUrl ?? ""}
        data-authenticated-user-id={authenticatedUserId ?? ""}
        data-has-runtime-atom={String(Boolean(fixtureRuntimeProbeAtom))}
        data-has-atom-registry={String(Boolean(hostServices.atomRegistry))}
      >
        <header>
          <span>Test Workspace Shell</span>
          <button
            type="button"
            data-testid="test-extension-switch-to-code"
            onClick={() => void host.navigation.switchMode("code")}
          >
            Back to Code
          </button>
        </header>
        <main>{children}</main>
      </div>
    );
  }

  function TestExtensionWorkspaceRoute({
    host,
    workspace,
    splat,
  }: AppExtensionWorkspaceRouteProps) {
    const cloudSettings = hostServices.getCloudConnectionSettings();
    const authenticatedUserId = useAtomValue(hostServices.authenticatedUserIdAtom);
    const serviceProjectWorkspaces = useAtomValue(hostServices.cloudProjectWorkspaces.atom);
    const serviceOwner = serviceProjectWorkspaces.get(TEST_EXTENSION_PROJECT_ID) ?? null;
    const contextOwner = host.getCloudProjectWorkspace(TEST_EXTENSION_PROJECT_ID);
    const resolvedOwner = contextOwner ?? serviceOwner;

    useEffect(() => {
      if (workspace === null) {
        void host.navigation.openWorkspace(DEFAULT_FIXTURE_WORKSPACE, { replace: true });
      }
    }, [host.navigation, workspace]);

    if (workspace === null) {
      return <section data-testid="test-extension-workspace-redirecting">Redirecting...</section>;
    }

    return (
      <section
        data-testid="test-extension-workspace-route"
        data-workspace={workspace}
        data-splat={splat}
      >
        <h1>Workspace overview fixture</h1>
        <p data-testid="test-extension-workspace-slug">{workspace}</p>
        <p data-testid="test-extension-splat-value">{splat || "root"}</p>
        <p data-testid="test-extension-cloud-server-url">
          {cloudSettings.cloudServerUrl ?? "none"}
        </p>
        <p data-testid="test-extension-authenticated-user-id">{authenticatedUserId ?? "none"}</p>
        <p data-testid="test-extension-project-owner-context">
          {contextOwner ? `${contextOwner.id}:${contextOwner.slug}:${contextOwner.name}` : "none"}
        </p>
        <p data-testid="test-extension-project-owner-service">
          {serviceOwner ? `${serviceOwner.id}:${serviceOwner.slug}:${serviceOwner.name}` : "none"}
        </p>
        <button
          type="button"
          data-testid="test-extension-open-space"
          onClick={() => void host.navigation.openWorkspace("beacon", { path: "spaces/checkout" })}
        >
          Open Beacon checkout space
        </button>
        <button
          type="button"
          data-testid="test-extension-open-thread"
          onClick={() => void host.navigation.openThread(TEST_EXTENSION_THREAD_REF)}
        >
          Open fixture thread
        </button>
        <button
          type="button"
          data-testid="test-extension-open-project"
          onClick={() => void host.navigation.openProject(TEST_EXTENSION_PROJECT_REF)}
        >
          Open fixture project
        </button>
        {resolvedOwner ? (
          <button
            type="button"
            data-testid="test-extension-open-project-workspace"
            onClick={() => void host.navigation.openWorkspace(resolvedOwner.slug)}
          >
            Open owning workspace
          </button>
        ) : null}
      </section>
    );
  }

  return {
    Shell: TestExtensionShell,
    WorkspaceRoute: TestExtensionWorkspaceRoute,
    modeSwitchActions: [
      {
        id: "test-open-workspace",
        label: "Workspace overview",
        targetMode: "workspace",
      },
    ],
    resourceActions: (resource) => {
      if (resource.kind === "cloud-thread") {
        return [
          {
            id: "test-open-in-workspace",
            label: "Open in workspace",
            target: {
              kind: "workspace",
              workspace: resource.workspace?.slug ?? DEFAULT_FIXTURE_WORKSPACE,
              path: `conversations/${encodeURIComponent(resource.threadRef.threadId)}`,
            },
            placement: ["menu", "header"],
          },
        ];
      }
      if (resource.kind === "cloud-project") {
        return [
          {
            id: "test-open-project-in-workspace",
            label: "Open in workspace",
            target: {
              kind: "workspace",
              workspace: resource.workspace.slug,
            },
            placement: ["menu"],
          },
        ];
      }
      return [];
    },
    settingsDestinations: [
      {
        id: "test-workspace-settings",
        label: "Workspace settings",
        target: { kind: "workspace", workspace: DEFAULT_FIXTURE_WORKSPACE, path: "settings" },
      },
    ],
    servicesLayer: Layer.empty,
  };
};
