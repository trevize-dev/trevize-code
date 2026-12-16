import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type {
  AppExtensionFactory,
  AppExtensionWorkspaceRouteProps,
} from "../../src/appExtension/types";

const TEST_EXTENSION_THREAD_REF = {
  environmentId: EnvironmentId.make("env-fixture"),
  threadId: ThreadId.make("thread-fixture"),
};

export const createAppExtension: AppExtensionFactory = (hostServices) => {
  // Proves extensions can define atoms on the shared host runtime without importing host internals.
  const cloudServerUrlAtom = hostServices.connectionAtomRuntime.atom(
    Effect.sync(() => hostServices.getCloudConnectionSettings().cloudServerUrl),
  );

  function TestExtensionWorkspaceRoute({
    host,
    workspace,
    splat,
  }: AppExtensionWorkspaceRouteProps) {
    const authenticatedUserId = useAtomValue(hostServices.authenticatedUserIdAtom);
    return (
      <section data-testid="test-extension-workspace-route">
        <p data-testid="test-extension-workspace-slug">{workspace ?? "none"}</p>
        <p data-testid="test-extension-splat-value">{splat || "root"}</p>
        <p data-testid="test-extension-has-runtime-atom">{String(Boolean(cloudServerUrlAtom))}</p>
        <p data-testid="test-extension-authenticated-user-id">{authenticatedUserId ?? "none"}</p>
        <button
          type="button"
          onClick={() =>
            void host.navigation.openThread(TEST_EXTENSION_THREAD_REF, { replace: true })
          }
        >
          Open fixture thread
        </button>
        <button
          type="button"
          onClick={() => void host.navigation.openSettings("/settings/general")}
        >
          Open settings
        </button>
      </section>
    );
  }

  return {
    WorkspaceRoute: TestExtensionWorkspaceRoute,
    servicesLayer: Layer.empty,
  };
};
