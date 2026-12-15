import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import { useEffect } from "react";

import type {
  AppExtension,
  AppExtensionShellProps,
  AppExtensionWorkspaceRouteProps,
} from "../../src/appExtension/types";

const DEFAULT_FIXTURE_WORKSPACE = "acme";

const TEST_EXTENSION_THREAD_REF = {
  environmentId: EnvironmentId.make("env-fixture"),
  threadId: ThreadId.make("thread-fixture"),
};

const TEST_EXTENSION_PROJECT_REF = {
  environmentId: EnvironmentId.make("env-fixture"),
  projectId: ProjectId.make("project-fixture"),
};

function TestExtensionShell({ host, children }: AppExtensionShellProps) {
  return (
    <div
      data-testid="test-extension-shell"
      data-mode={host.mode}
      data-pathname={host.pathname}
      data-workspace={host.workspace ?? ""}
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

function TestExtensionWorkspaceRoute({ host, workspace, splat }: AppExtensionWorkspaceRouteProps) {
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
    </section>
  );
}

export const appExtension: AppExtension = {
  Shell: TestExtensionShell,
  WorkspaceRoute: TestExtensionWorkspaceRoute,
  modeSwitchActions: [
    {
      id: "test-open-workspace",
      label: "Workspace overview",
      targetMode: "workspace",
    },
  ],
  settingsDestinations: [
    {
      id: "test-workspace-settings",
      label: "Workspace settings",
      target: { kind: "workspace", workspace: DEFAULT_FIXTURE_WORKSPACE, path: "settings" },
    },
  ],
  servicesLayer: Layer.empty,
};
