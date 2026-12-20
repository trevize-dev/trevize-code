import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { TrevizeSpaces, type TrevizeApi } from "@t3tools/client-runtime/trevize";
import type { WorktreeSetupStage } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { getMessages, mSource, msg, part, plural, T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ArrowUpIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCwIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Schema from "effect/Schema";

import ChatView from "~/components/ChatView";
import { WorkLogRow } from "~/components/chat/WorkLog";
import {
  Elapsed,
  ShimmerOverlay,
  StageIcon,
  stageRowClassName,
} from "~/components/chat/WorktreeSetupCard";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import type { MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadShell } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import * as Trevize from "./commands";
import {
  addSpaceBootMessage,
  clearCompletedSpaceBoot,
  recordSpaceBootStage,
  removeSpaceBootMessage,
  takeClientQueuedSpaceMessages,
  updateSpaceBootMessage,
  useSpaceBoot,
  type SpaceBootEntry,
  type SpaceBootMessage,
} from "./spaceBoot";
import { savedThreadRef, useSpaceThreadTarget } from "./SpacePanel";
import { openSpaceMembers } from "./SpaceMembersDialog";
import { openSpaceSettings, useArchiveSpace } from "./SpaceSettingsDialog";
import {
  SpaceBadge,
  ThreadStatusDot,
  compactAge,
  spaceThreadTitle,
  useSpaces,
  type Space,
  type SpacesState,
} from "./Spaces";

const SpaceTabs = Schema.Array(Schema.String);
const NO_TABS: ReadonlyArray<string> = [];
const spaceTabsStorageKey = (spaceId: string) => `t3code:trevize:space-tabs:v1:${spaceId}`;

/** Threads whose space panel this session already opened, so closing it sticks. */
const spacePanelOpened = new Set<string>();

/**
 * A space: its orchestrator chat as the first tab, then agent threads the
 * user opened. `tab` is the active agent's Trevize thread id; absent is the
 * orchestrator.
 */
export function SpaceView({ spaceId, tab }: { readonly spaceId: string; readonly tab?: string }) {
  const gt = useGT();
  const state = useSpaces();
  const space = state.spaces.find((candidate) => candidate.id === spaceId) ?? null;
  if (space === null) {
    return (
      <SpacePage titleRow={null}>
        {state.loaded ? (
          <SpaceEmpty
            title={gt`Space unavailable`}
            description={gt`This space was archived, or Trevize Cloud doesn't list it for your account.`}
          />
        ) : (
          <SpaceEmpty title={gt`Loading space`} busy />
        )}
      </SpacePage>
    );
  }
  return <SpaceContent key={space.id} space={space} tab={tab ?? null} state={state} />;
}

function SpacePage({ titleRow, children }: { titleRow: ReactNode; children: ReactNode }) {
  return (
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <WorkspacePageHeader electron={isElectron}>{titleRow}</WorkspacePageHeader>
      {children}
    </SidebarInset>
  );
}

function SpaceEmpty(props: {
  readonly title: string;
  readonly description?: string;
  readonly busy?: boolean;
  readonly action?: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        {props.busy ? <Spinner /> : null}
        <EmptyTitle>{props.title}</EmptyTitle>
        {props.description ? <EmptyDescription>{props.description}</EmptyDescription> : null}
      </EmptyHeader>
      {props.action ? <EmptyContent>{props.action}</EmptyContent> : null}
    </Empty>
  );
}

function SpaceContent({
  space,
  tab,
  state,
}: {
  readonly space: Space;
  readonly tab: string | null;
  readonly state: SpacesState;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const canOperate = TrevizeSpaces.canOperateSpace(space);
  const threads = TrevizeSpaces.spaceThreads(space.id, state.threads, state.environments);
  const agents = TrevizeSpaces.spaceAgents(space, state.threads, state.environments);
  const orchestrator = TrevizeSpaces.findOrchestratorThread(space, threads);
  const [openTabs, setOpenTabs] = useLocalStorage(
    spaceTabsStorageKey(space.id),
    NO_TABS,
    SpaceTabs,
  );
  const activeThread =
    tab === null ? orchestrator : (threads.find((thread) => thread.id === tab) ?? null);

  const selectTab = (threadId: string | null) =>
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId: space.id },
      search: threadId === null ? {} : { tab: threadId },
    });
  const openAgent = (thread: TrevizeApi.TrevizeThread) => {
    setOpenTabs((current) => TrevizeSpaces.openSpaceTab(current, thread.id));
    selectTab(thread.id);
  };
  const closeTab = (threadId: string) => {
    const next = TrevizeSpaces.closeSpaceTab(openTabs, threadId, tab);
    setOpenTabs(next.tabs);
    if (next.active !== tab) selectTab(next.active);
  };
  // A link straight to an agent (e.g. from the palette) opens its tab too. Keyed
  // on the route only: closing the active tab drops it before the navigation
  // away lands, and reacting to `openTabs` would re-add it in between.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the routed tab into the persisted open-tabs list
  useEffect(() => {
    if (tab !== null) setOpenTabs((current) => TrevizeSpaces.openSpaceTab(current, tab));
  }, [setOpenTabs, tab]);

  const target = useSpaceThreadTarget(activeThread);
  const ref = savedThreadRef(target);
  const shell = useThreadShell(ref);
  const connectError = useConnectSpaceThread(activeThread, target?._tag === "Connect");
  const sendQueuedMessage = useAtomCommand(Trevize.sendSpaceMessage, { reportFailure: false });
  const boot = useSpaceBoot(space.id);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the space panel in the right-panel store the first time each thread shows
  useEffect(() => {
    if (ref === null) return;
    const key = scopedThreadKey(ref);
    if (spacePanelOpened.has(key)) return;
    spacePanelOpened.add(key);
    useRightPanelStore.getState().openSpace(ref, space.id, true);
  }, [ref, space.id]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes client-queued boot messages once the orchestrator chat is live, keeping failed ones visible for retry
  useEffect(() => {
    if (tab !== null || ref === null || shell === null) return;
    const pending = takeClientQueuedSpaceMessages(space.id);
    if (pending.length === 0) {
      clearCompletedSpaceBoot(space.id);
      return;
    }
    void (async () => {
      for (const message of pending) {
        const result = await sendQueuedMessage({ spaceId: space.id, message: message.text });
        if (result._tag === "Success") {
          removeSpaceBootMessage(space.id, message.id);
          continue;
        }
        if (isAtomCommandInterrupted(result)) {
          updateSpaceBootMessage(space.id, message.id, { status: "queued-client" });
          return;
        }
        const cause = squashAtomCommandFailure(result);
        updateSpaceBootMessage(space.id, message.id, {
          status: "failed",
          ...(cause instanceof Error ? { error: cause.message } : {}),
        });
      }
      clearCompletedSpaceBoot(space.id);
    })();
  }, [ref, sendQueuedMessage, shell, space.id, tab]);

  const retryFailedBootMessage = async (message: SpaceBootMessage) => {
    updateSpaceBootMessage(space.id, message.id, { status: "sending", error: undefined });
    const result = await sendQueuedMessage({ spaceId: space.id, message: message.text });
    if (result._tag === "Success") {
      removeSpaceBootMessage(space.id, message.id);
      clearCompletedSpaceBoot(space.id);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    updateSpaceBootMessage(space.id, message.id, {
      status: "failed",
      ...(cause instanceof Error ? { error: cause.message } : {}),
    });
  };

  const handleNewThread = useNewThreadHandler();
  const orchestratorTarget = useSpaceThreadTarget(orchestrator);
  const orchestratorShell = useThreadShell(savedThreadRef(orchestratorTarget));
  // New agents start in the project of the thread on screen, else the orchestrator's.
  const projectShell = shell ?? orchestratorShell;
  const newAgentProject =
    projectShell === null
      ? null
      : scopeProjectRef(projectShell.environmentId, projectShell.projectId);

  const titleRow = (
    <SpaceTabBar
      space={space}
      threads={threads}
      agents={agents}
      openTabs={openTabs}
      active={tab}
      onSelect={selectTab}
      onClose={closeTab}
      onOpenAgent={openAgent}
      onNewAgent={
        newAgentProject === null || !canOperate ? null : () => void handleNewThread(newAgentProject)
      }
    />
  );

  const failedBootMessages =
    tab === null ? boot.messages.filter((message) => message.status === "failed") : [];

  if (ref !== null && shell !== null) {
    return (
      <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
        {failedBootMessages.length > 0 ? (
          <div className="border-b border-border bg-destructive/10 px-4 py-2">
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-2">
              {failedBootMessages.map((message) => (
                <div
                  key={message.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">{message.text}</p>
                    <p className="text-destructive-foreground">
                      {message.error ?? gt`Could not send queued message`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => void retryFailedBootMessage(message)}
                    >
                      <RotateCwIcon />
                      <T>Retry</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => removeSpaceBootMessage(space.id, message.id)}
                    >
                      <T>Dismiss</T>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        <ChatView
          environmentId={ref.environmentId}
          threadId={ref.threadId}
          routeKind="server"
          titleRow={titleRow}
          {...(canOperate
            ? {}
            : {
                readOnlyReason: gt`You're a viewer in this space. Ask an owner for member access to send messages.`,
              })}
        />
      </SidebarInset>
    );
  }
  return (
    <SpacePage titleRow={titleRow}>
      <SpaceThreadPending
        space={space}
        tab={tab}
        thread={activeThread}
        state={state}
        target={target}
        connectError={connectError}
        canOperate={canOperate}
        onBack={() => selectTab(null)}
      />
    </SpacePage>
  );
}

/** Connects a space thread's environment through Trevize once, when this device hasn't saved it. */
function useConnectSpaceThread(thread: TrevizeApi.TrevizeThread | null, needed: boolean) {
  const connect = useAtomCommand(Trevize.openTask, { reportFailure: false });
  const attempted = useRef(new Set<string>());
  const [error, setError] = useState<{ threadId: string; message: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks Trevize to connect the thread's environment once when this device lacks it
  useEffect(() => {
    if (!needed || thread === null || attempted.current.has(thread.id)) return;
    attempted.current.add(thread.id);
    void connect(thread).then(async (result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const cause = squashAtomCommandFailure(result);
      const m = await getMessages();
      setError({
        threadId: thread.id,
        message: cause instanceof Error ? cause.message : m(msg("Trevize could not connect it.")),
      });
    });
  }, [connect, needed, thread]);
  return thread !== null && error?.threadId === thread.id ? error.message : null;
}

function spaceBootStageLabel(
  stage: TrevizeSpaces.SpaceBootStage,
  recovering: boolean,
  resolve: MessageResolver = mSource,
): string {
  switch (stage) {
    case "sandbox":
      return recovering
        ? resolve(msg("Creating a replacement sandbox"))
        : resolve(msg("Creating sandbox"));
    case "network":
      return resolve(msg("Securing network access"));
    case "repositories":
      return resolve(msg("Preparing repositories and /shared"));
    case "runtime":
      return resolve(msg("Starting Trevize Code"));
    case "orchestrator":
      return resolve(msg("Launching orchestrator"));
    case "connecting":
      return resolve(msg("Connecting to orchestrator"));
  }
}

function SpaceBootStageRow(props: {
  readonly stage: TrevizeSpaces.SpaceBootStage;
  readonly progress: TrevizeSpaces.SpaceBootProgress;
  readonly boot: SpaceBootEntry;
}) {
  const index = TrevizeSpaces.SPACE_BOOT_STAGES.indexOf(props.stage);
  const current = props.progress.stageIndex;
  const status: WorktreeSetupStage["status"] =
    props.progress.failed && index === current
      ? "failed"
      : index < current
        ? "done"
        : index === current
          ? "running"
          : "pending";
  const running = status === "running";
  const messages = useMessages();
  const label = spaceBootStageLabel(props.stage, props.progress.recovering, messages);
  const nextStage = TrevizeSpaces.SPACE_BOOT_STAGES[index + 1];
  const startedAt = props.boot.stageStartedAt[props.stage] ?? null;
  const endedAt = nextStage === undefined ? null : (props.boot.stageStartedAt[nextStage] ?? null);
  return (
    <WorkLogRow
      data-space-boot-stage={props.stage}
      data-space-boot-status={status}
      icon={
        <span className={cn("text-icon-muted", status === "pending" && "opacity-40")}>
          <StageIcon status={status} />
        </span>
      }
      label={
        <span
          ref={running ? observeVisibleAnimation : undefined}
          className={cn("relative block truncate", stageRowClassName(status))}
        >
          {label}
          {running ? <ShimmerOverlay>{label}</ShimmerOverlay> : null}
        </span>
      }
      trailing={
        status === "pending" ? null : (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums empty:hidden">
            <Elapsed startedAt={startedAt} endedAt={endedAt} live={running} />
          </span>
        )
      }
    />
  );
}

function SpaceBootMessageItem({
  message,
  onRetry,
}: {
  readonly message: SpaceBootMessage;
  readonly onRetry?: () => void;
}) {
  const gt = useGT();
  const statusLabel =
    message.status === "sending"
      ? gt`Queueing…`
      : message.status === "queued-server" || message.status === "queued-client"
        ? gt`Queued for orchestrator`
        : message.status === "delivered"
          ? gt`Sent to orchestrator`
          : (message.error ?? gt`Could not queue message`);
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="max-w-[85%] rounded-2xl border border-border bg-secondary/60 px-3.5 py-2 text-sm whitespace-pre-wrap text-foreground">
        {message.text}
      </div>
      <div className="flex items-center gap-2 px-1">
        <span
          className={cn(
            "text-2xs",
            message.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {statusLabel}
        </span>
        {message.status === "failed" && onRetry ? (
          <Button size="xs" variant="outline" onClick={onRetry}>
            <RotateCwIcon />
            <T>Retry</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function SpaceBootView(props: {
  readonly space: Space;
  readonly progress: TrevizeSpaces.SpaceBootProgress;
  readonly connectError: string | null;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const boot = useSpaceBoot(props.space.id);
  const [draft, setDraft] = useState("");
  const [retrying, setRetrying] = useState(false);
  const queueFirstMessage = useAtomCommand(Trevize.queueSpaceFirstMessage, {
    reportFailure: false,
  });
  const retryEnvironment = useAtomCommand(Trevize.retrySpaceEnvironment, { reportFailure: false });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records each reached boot stage timestamp so elapsed counters tick accurately
  useEffect(() => {
    recordSpaceBootStage(props.space.id, props.progress.stage, props.progress.phaseStartedAt);
  }, [props.progress.phaseStartedAt, props.progress.stage, props.space.id]);

  const startFailed = props.progress.failed;
  const failed = startFailed || props.connectError !== null;
  const errorText = props.connectError ?? props.progress.error;
  const repoCount = props.space.repositoryIds.length;
  const instructionsPreview = props.space.instructions?.trim() || props.space.description?.trim();
  const queuedCount = boot.messages.filter(
    (message) => message.status === "queued-server" || message.status === "queued-client",
  ).length;

  const deliverBootMessage = async (id: SpaceBootMessage["id"], text: string) => {
    updateSpaceBootMessage(props.space.id, id, { status: "sending", error: undefined });
    const result = await queueFirstMessage({ spaceId: props.space.id, message: text });
    if (result._tag === "Success") {
      if (result.value.status === "queued") {
        updateSpaceBootMessage(props.space.id, id, { status: "queued-server" });
      } else if (result.value.status === "delivered") {
        updateSpaceBootMessage(props.space.id, id, { status: "delivered" });
      } else {
        updateSpaceBootMessage(props.space.id, id, { status: "queued-client" });
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    updateSpaceBootMessage(props.space.id, id, {
      status: "failed",
      ...(cause instanceof Error ? { error: cause.message } : {}),
    });
  };

  const submitMessage = async () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft("");
    const id = addSpaceBootMessage(props.space.id, trimmed);
    await deliverBootMessage(id, trimmed);
  };

  const handleRetry = async () => {
    setRetrying(true);
    await retryEnvironment(props.space.id);
    setRetrying(false);
  };

  const composerPlaceholder =
    boot.messages.length > 0
      ? gt`Queue another message while the space starts…`
      : gt`Tell the orchestrator what to work on while the space starts…`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-4 py-8">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
          <div className="flex items-start gap-3">
            <SpaceBadge space={props.space} size="lg" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-base font-semibold text-foreground">
                  {props.space.name}
                </h1>
                {repoCount > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {gt`${plural(
                      { count: repoCount },
                      {
                        one: part`${{ count: repoCount }} repository`,
                        other: part`${{ count: repoCount }} repositories`,
                      },
                    )}`}
                  </span>
                ) : null}
              </div>
              {instructionsPreview ? (
                <p className="line-clamp-2 text-sm text-muted-foreground">{instructionsPreview}</p>
              ) : null}
            </div>
          </div>

          {boot.messages.length > 0 ? (
            <div className="space-y-3">
              {boot.messages.map((message) => (
                <SpaceBootMessageItem
                  key={message.id}
                  message={message}
                  {...(message.status === "failed"
                    ? { onRetry: () => void deliverBootMessage(message.id, message.text) }
                    : {})}
                />
              ))}
            </div>
          ) : null}

          <section aria-label={gt`Starting space`} className="space-y-1">
            {TrevizeSpaces.SPACE_BOOT_STAGES.map((stage) => (
              <SpaceBootStageRow key={stage} stage={stage} progress={props.progress} boot={boot} />
            ))}
            {failed ? (
              <div className="mt-3 ml-8 space-y-2">
                <p className="text-xs text-destructive-foreground">
                  {errorText ?? gt`The space's sandbox did not start.`}
                </p>
                {startFailed && props.canOperate ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={retrying}
                    onClick={() => void handleRetry()}
                  >
                    {retrying ? <Spinner size="xs" /> : <RotateCwIcon />}
                    <T>Try again</T>
                  </Button>
                ) : null}
              </div>
            ) : (
              <p className="mt-2 ml-8 text-xs text-muted-foreground">
                {queuedCount > 0
                  ? gt`${plural(
                      { count: queuedCount },
                      {
                        one: part`${{ count: queuedCount }} message queued. The orchestrator will handle it as soon as the sandbox is ready.`,
                        other: part`${{ count: queuedCount }} messages queued. The orchestrator will handle them as soon as the sandbox is ready.`,
                      },
                    )}`
                  : props.canOperate
                    ? gt`You can type your first message below while the sandbox starts.`
                    : gt`Preparing the space's sandbox and orchestrator.`}
              </p>
            )}
          </section>
        </div>
      </div>

      {props.canOperate && !failed ? (
        <div className="border-t border-border/60 px-4 py-3">
          <form
            className="mx-auto flex w-full max-w-2xl items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void submitMessage();
            }}
          >
            <div className="min-w-0 flex-1">
              <Textarea
                rows={2}
                placeholder={composerPlaceholder}
                aria-label={gt`First message for the space`}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void submitMessage();
                  }
                }}
              />
            </div>
            <Button
              type="submit"
              size="icon"
              disabled={draft.trim().length === 0}
              aria-label={gt`Queue message`}
            >
              <ArrowUpIcon />
            </Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function SpaceThreadPending(props: {
  readonly space: Space;
  readonly tab: string | null;
  readonly thread: TrevizeApi.TrevizeThread | null;
  readonly state: SpacesState;
  readonly target: ReturnType<typeof useSpaceThreadTarget>;
  readonly connectError: string | null;
  readonly canOperate: boolean;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  if (props.tab !== null && props.thread === null) {
    return (
      <SpaceEmpty
        title={gt`Agent not found`}
        description={gt`This agent is no longer listed in the space.`}
        action={
          <Button size="sm" variant="outline" onClick={props.onBack}>
            <T>Back to the space chat</T>
          </Button>
        }
      />
    );
  }
  if (props.target?._tag === "Unavailable") {
    return <SpaceEmpty title={gt`Can't open this thread`} description={props.target.reason} />;
  }
  if (props.tab === null) {
    const primaryEnv = TrevizeSpaces.primarySpaceEnvironment(
      props.space.id,
      props.state.environments,
    );
    const progress = TrevizeSpaces.resolveSpaceBootProgress({
      environment: primaryEnv,
      orchestratorThread: props.thread,
    });
    return (
      <SpaceBootView
        space={props.space}
        progress={progress}
        connectError={props.connectError}
        canOperate={props.canOperate}
      />
    );
  }
  if (props.connectError !== null) {
    return <SpaceEmpty title={gt`Couldn't connect`} description={props.connectError} />;
  }
  return (
    <SpaceEmpty
      busy
      title={gt({ context: "loading state, opening a thread" })`Opening`}
      description={gt`Connecting to the space's environment. A sleeping sandbox takes a minute to wake.`}
    />
  );
}

const TAB_CLASS =
  "flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const tabTone = (active: boolean) =>
  active
    ? "bg-accent text-foreground"
    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground";

function SpaceTabBar(props: {
  readonly space: Space;
  readonly threads: ReadonlyArray<TrevizeApi.TrevizeThread>;
  readonly agents: ReadonlyArray<TrevizeApi.TrevizeThread>;
  readonly openTabs: ReadonlyArray<string>;
  readonly active: string | null;
  readonly onSelect: (threadId: string | null) => void;
  readonly onClose: (threadId: string) => void;
  readonly onOpenAgent: (thread: TrevizeApi.TrevizeThread) => void;
  /** Null while no project of the space is known on this device. */
  readonly onNewAgent: (() => void) | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const tabs = props.openTabs.flatMap((id) => {
    const thread = props.threads.find((candidate) => candidate.id === id);
    return thread && thread.id !== props.space.orchestratorThreadId ? [thread] : [];
  });
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div role="tablist" aria-label={props.space.name} className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          role="tab"
          aria-selected={props.active === null}
          className={cn(TAB_CLASS, "max-w-56", tabTone(props.active === null))}
          onClick={() => props.onSelect(null)}
        >
          <SpaceBadge space={props.space} />
          <span className="truncate font-medium">{props.space.name}</span>
        </button>
        {tabs.map((thread) => {
          const active = props.active === thread.id;
          const title = spaceThreadTitle(thread, resolve);
          return (
            <div
              key={thread.id}
              className={cn(TAB_CLASS, "group/tab max-w-52 pr-1 pl-1.5", tabTone(active))}
            >
              <PanelTabCloseButton
                label={gt`Close ${{ title }}`}
                onClick={() => props.onClose(thread.id)}
              >
                <ThreadStatusDot thread={thread} />
              </PanelTabCloseButton>
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="min-w-0 cursor-pointer truncate pr-1 outline-none"
                onClick={() => props.onSelect(thread.id)}
              >
                {title}
              </button>
            </div>
          );
        })}
      </div>
      <AgentPicker agents={props.agents} onOpen={props.onOpenAgent} onNewAgent={props.onNewAgent} />
      <span className="flex-1" />
      <SpaceMenu space={props.space} />
    </div>
  );
}

function AgentPicker(props: {
  readonly agents: ReadonlyArray<TrevizeApi.TrevizeThread>;
  readonly onOpen: (thread: TrevizeApi.TrevizeThread) => void;
  readonly onNewAgent: (() => void) | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? props.agents.filter((agent) =>
        spaceThreadTitle(agent, resolve).toLowerCase().includes(needle),
      )
    : props.agents;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`Open an agent`} />}
      >
        <PlusIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" padding="compact" width="md">
        <div className="space-y-2">
          <Input
            autoFocus
            size="sm"
            type="search"
            placeholder={gt`Search agents`}
            aria-label={gt`Search agents`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="px-1 text-xs font-medium text-muted-foreground">
            <T>Agents</T>
          </div>
          {matches.length === 0 ? (
            <p className="px-1 text-sm text-muted-foreground">
              {props.agents.length === 0 ? (
                <T>No agents in this space yet.</T>
              ) : (
                <T>No matching agents.</T>
              )}
            </p>
          ) : (
            <ul className="max-h-72 overflow-y-auto">
              {matches.map((agent) => (
                <li key={agent.id}>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full justify-start"
                    onClick={() => {
                      setOpen(false);
                      props.onOpen(agent);
                    }}
                  >
                    <ThreadStatusDot thread={agent} />
                    <span className="min-w-0 flex-1 truncate text-left">
                      {spaceThreadTitle(agent, resolve)}
                    </span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {compactAge(agent.updatedAt ?? agent.createdAt)}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {props.onNewAgent ? (
            <Button
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              onClick={() => {
                setOpen(false);
                props.onNewAgent?.();
              }}
            >
              <PlusIcon />
              <T>New agent</T>
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function SpaceMenu({ space }: { readonly space: Space }) {
  const gt = useGT();
  const archive = useArchiveSpace();
  const hasMembers = TrevizeSpaces.spaceHasMembers(space);
  const canOperate = TrevizeSpaces.canOperateSpace(space);
  const canManage = TrevizeSpaces.canManageSpace(space);
  if (!hasMembers && !canOperate) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`${{ name: space.name }} actions`}
          />
        }
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        {hasMembers ? (
          <MenuItem onClick={() => openSpaceMembers(space.id)}>
            <UsersIcon />
            <T>Members…</T>
          </MenuItem>
        ) : null}
        {canOperate ? (
          <MenuItem onClick={() => openSpaceSettings(space.id)}>
            <SettingsIcon />
            <T>Space settings…</T>
          </MenuItem>
        ) : null}
        {canManage ? (
          <MenuItem variant="destructive" onClick={() => void archive(space)}>
            <ArchiveIcon />
            <T>Archive space…</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
