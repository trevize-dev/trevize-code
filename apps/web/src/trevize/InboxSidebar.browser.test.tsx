import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { TrevizeCloudProjection } from "@t3tools/client-runtime/trevize";
import * as DateTime from "effect/DateTime";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import type { StateStorage } from "zustand/middleware";

import "~/index.css";

import { render } from "../../test/render";
import { SettingsWorkRail } from "../components/settings/WorkspaceSettingsNav";
import { SidebarProvider } from "../components/ui/sidebar";
import { createLocalInboxDoneStore } from "./inboxDoneStore";
import { InboxSidebar } from "./InboxSidebar";
import { WorkRail } from "./WorkRail";
import { resolveWorkView, setWorkView, useWorkView } from "./workView";

vi.mock("./workView", { spy: true });
vi.mock("../appExtension/activeExtension", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    getActiveAppExtension: () => ({}),
    hostAuthenticatedUserIdAtom: Atom.make<string | null>("usr_ada"),
  };
});
vi.mock("./Spaces", () => ({
  useSpaceEnvironmentIds: () => new Set(),
}));
vi.mock("../state/entities", () => ({
  useProjects: vi.fn(() => []),
  useQuietThreadShells: vi.fn(() => []),
  useDelegatedUnderParent: () => new Set(),
  useAllEnvironmentShellsBootstrapped: () => true,
}));
vi.mock("../hooks/useThreadRouteTarget", () => ({
  useThreadRouteTarget: vi.fn(() => null),
}));
vi.mock("../components/sidebar/SidebarChrome", () => ({
  SidebarChromeFooter: () => <div data-testid="sidebar-footer" />,
}));
vi.mock("../components/ProjectFavicon", () => ({
  ProjectFavicon: () => null,
}));

import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../state/entities";

const ENV = EnvironmentId.make("laptop");
const CLOUD = TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;

function makeProject(id: string, title: string): EnvironmentProject {
  return {
    environmentId: ENV,
    id: ProjectId.make(id),
    title: TrimmedNonEmptyString.make(title),
    workspaceRoot: TrimmedNonEmptyString.make(`/repo/${id}`),
    repositoryIdentity: {
      canonicalKey: `github.com/acme/${id}`,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `https://github.com/acme/${id}`,
      },
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-16T09:00:00.000Z",
    updatedAt: "2026-12-16T09:00:00.000Z",
    archivedAt: null,
  };
}

function makeQuestionShell(
  id: string,
  projectId: ProjectId,
  requestId: string,
  title: string,
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const createdAt = DateTime.makeUnsafe("2026-12-16T11:30:00.000Z");
  const modelSelection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: TrimmedNonEmptyString.make("gpt-5"),
  };
  return {
    environmentId: ENV,
    id: threadId,
    projectId,
    title,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: true,
    pendingUserInputAt: "2026-12-16T11:30:00.000Z",
    pendingSubagentRequest: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T11:30:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId,
      title,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      activeProviderThreadId: null,
      latestRunId: null,
      activeRunId: null,
      status: "waiting",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(requestId),
        kind: "user_input",
        createdAt,
      },
      latestVisibleMessage: null,
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
      itemCount: 1,
      visibleItemCount: 1,
      createdAt,
      updatedAt: createdAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
    },
  };
}

function memoryStorage(): StateStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe("InboxSidebar and WorkRail", () => {
  it("opens a thread while staying on Inbox, marks done without touching the thread, and returns on a new question", async () => {
    using stack = new DisposableStack();
    const acmeProject = makeProject("shop", "Shop");
    const workView = resolveWorkView({
      stored: "inbox",
      ownership: {
        workspaces: [
          { id: "acme-id", name: "Acme", slug: "acme" },
          { id: "beacon-id", name: "Beacon", slug: "beacon" },
        ],
        cloudProjects: { cloudShop: "acme-id" },
        sandboxes: {},
      },
      projects: [
        acmeProject,
        {
          environmentId: CLOUD,
          id: ProjectId.make("cloudShop"),
          repositoryIdentity: acmeProject.repositoryIdentity,
        },
      ],
    });
    vi.mocked(useWorkView).mockReturnValue(workView);
    stack.defer(() => vi.mocked(useWorkView).mockReset());
    vi.mocked(setWorkView).mockClear();
    vi.mocked(useProjects).mockReturnValue([acmeProject]);
    const shell = makeQuestionShell("t-1", acmeProject.id, "req-1", "Clarify checkout copy");
    vi.mocked(useQuietThreadShells).mockReturnValue([shell]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);

    const routeReveal = { observedKey: null as string | null, pendingKey: null as string | null };
    const doneStore = createLocalInboxDoneStore({
      name: "browser-test-done",
      storage: memoryStorage(),
    });

    await using screen = await render(
      <SidebarProvider>
        <InboxSidebar routeReveal={routeReveal} doneStore={doneStore} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Clarify checkout copy")).toBeInTheDocument();
    await expect.element(screen.getByText("Shop")).toBeInTheDocument();
    await expect.element(screen.getByText("Agent has a question")).toBeInTheDocument();

    // Clicking opens the real thread and never switches away from Inbox.
    await userEvent.click(screen.getByText("Clarify checkout copy"));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe(`/${ENV}/t-1`));
    expect(setWorkView).not.toHaveBeenCalled();

    // Route reveal observes the opened thread so leaving Inbox later does not snap to All work.
    vi.mocked(useThreadRouteTarget).mockReturnValue({
      kind: "server",
      threadRef: scopeThreadRef(ENV, ThreadId.make("t-1")),
    });
    await screen.rerender(
      <SidebarProvider>
        <InboxSidebar routeReveal={routeReveal} doneStore={doneStore} />
      </SidebarProvider>,
    );
    expect(routeReveal.observedKey).toBe(`${ENV}:t-1`);
    expect(routeReveal.pendingKey).toBeNull();

    // Marking as done hides this revision and shows the empty state.
    await userEvent.click(screen.getByRole("button", { name: "Mark as done" }));
    await expect.element(screen.getByText("All caught up")).toBeInTheDocument();
    expect(shell.hasPendingUserInput).toBe(true);
    expect(shell.settledOverride).toBeNull();

    // A new question brings the thread back.
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeQuestionShell("t-1", acmeProject.id, "req-2", "Clarify checkout copy"),
    ]);
    await screen.rerender(
      <SidebarProvider>
        <InboxSidebar routeReveal={routeReveal} doneStore={doneStore} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Clarify checkout copy")).toBeInTheDocument();
  });

  it("shows only Inbox and the sole workspace on the work rail, and omits Inbox in Settings", async () => {
    using stack = new DisposableStack();
    const workspaces = [
      { id: "acme-id", name: "Acme", slug: "acme", tone: 0 },
      { id: "beacon-id", name: "Beacon", slug: "beacon", tone: 1 },
    ];
    vi.mocked(useWorkView).mockReturnValue({
      view: "all",
      workspace: null,
      workspaces,
      pickable: true,
      multiplePlaces: true,
      projectKeys: null,
      owners: new Map(),
    });
    stack.defer(() => vi.mocked(useWorkView).mockReset());

    await using railScreen = await render(
      <WorkRail
        label="Views"
        includeInbox
        inboxCount={3}
        includeAllWork={false}
        includePersonal={false}
        workspaces={[workspaces[0]!]}
        value="inbox"
        onValueChange={() => {}}
      />,
    );
    await expect.element(railScreen.getByRole("button", { name: "Inbox (3)" })).toBeInTheDocument();
    await expect.element(railScreen.getByRole("button", { name: "Acme" })).toBeInTheDocument();
    expect(railScreen.getByRole("button", { name: "All work" }).query()).toBeNull();
    expect(railScreen.getByRole("button", { name: "Personal" }).query()).toBeNull();

    // Settings opens as a modal, and its rail leads with the button that leaves it.
    await using settingsScreen = await render(
      <DialogPrimitive.Root open>
        <SettingsWorkRail
          pathname="/settings/general"
          extension={{
            workspaceSettings: [
              { id: "members", label: "Members", icon: () => null, Component: () => null },
            ],
            inboxSource: { itemsAtom: Atom.make({ status: "ready", items: [] }) },
          }}
        />
      </DialogPrimitive.Root>,
    );
    await expect.element(settingsScreen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    await expect
      .element(settingsScreen.getByRole("button", { name: "Personal" }))
      .toBeInTheDocument();
    await expect.element(settingsScreen.getByRole("button", { name: "Acme" })).toBeInTheDocument();
    expect(settingsScreen.getByRole("button", { name: /Inbox/ }).query()).toBeNull();
  });
});
