import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { EyeIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { ChatHeader } from "../components/chat/ChatHeader";
import { resolveSendEnvMode } from "../components/ChatView.logic";
import { CloudLaunchCard } from "../components/chat/CloudLaunchCard";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import type { DraftThreadEnvMode } from "../composerDraftStore";
import {
  BROWSER_PANEL_DEFAULT_WIDTH,
  BROWSER_PANEL_WIDTH_STORAGE_KEY,
} from "../hooks/usePreviewPanelInlineSize";
import { cn } from "../lib/utils";
import { useEnvironmentSupportsRemoteDesktop } from "../state/entities";
import { remoteDesktopEnvironment } from "../state/remoteDesktop";
import { useEnvironmentScope } from "../state/session";
import type { ChatMessage } from "../types";
import { useCloudLaunch } from "./cloudLaunches";
import { useCloudSessionRepository } from "./cloudSessions";
import { useWakeSleepingTrevizeEnvironment } from "./TrevizeWake";

/** What a Trevize space adds to a thread's chat view. */
export type TrevizeChatViewProps =
  | {
      readonly routeKind: "server";
      /** Replaces the thread title row, e.g. with a space's tab bar. */
      readonly titleRow?: ReactNode;
      /** Read-only here whatever the connection allows, e.g. for a space viewer; shown over the composer. */
      readonly readOnlyReason?: string;
    }
  | {
      readonly routeKind: "draft";
      readonly titleRow?: ReactNode;
      readonly readOnlyReason?: never;
    };

/** The chat view's Trevize state: cloud launches and sandboxes, the remote desktop, read-only pairings. */
export function useTrevizeChatView(input: {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly activeThreadEnvironmentId: EnvironmentId | null;
  readonly activeEnvironment: {
    readonly environmentId: EnvironmentId;
    readonly connection: { readonly phase: string };
  } | null;
  readonly activeProjectRepositoryIdentity: RepositoryIdentity | null | undefined;
  readonly isServerThread: boolean;
}) {
  const canReadFiles = useEnvironmentScope(input.environmentId, AuthFilesystemReadScope);
  const remoteDesktopSupported = useEnvironmentSupportsRemoteDesktop(
    input.activeThreadEnvironmentId,
  );
  const canOperateDesktop = useAtomValue(
    remoteDesktopEnvironment.prepare.permissionAtom(input.activeThreadEnvironmentId),
  );
  // Opening a thread of a stopped Trevize Cloud environment wakes it.
  useWakeSleepingTrevizeEnvironment(
    input.activeEnvironment?.environmentId ?? null,
    input.activeEnvironment?.connection.phase === "connected",
  );
  // A cloud session starting from this draft: the draft shows it until the thread opens.
  const cloudLaunch = useCloudLaunch(input.routeThreadKey);
  const cloudRepository = useCloudSessionRepository(input.activeProjectRepositoryIdentity);
  const cloudLaunchMessages: ReadonlyArray<ChatMessage> | null =
    cloudLaunch === null
      ? null
      : cloudLaunch.messages.map((message) => ({
          id: message.id,
          role: "user",
          text: message.text,
          runId: null,
          streaming: false,
          createdAt: message.createdAt,
          updatedAt: message.createdAt,
        }));
  return {
    canReadFiles,
    desktopAvailable: remoteDesktopSupported && canOperateDesktop,
    cloudLaunch,
    cloudLaunchMessages,
    cloudLaunchCard:
      cloudLaunch === null || input.isServerThread ? null : (
        <CloudLaunchCard launch={cloudLaunch} />
      ),
    cloudRepository,
  };
}

/** Only a draft can start in the cloud, and only while Trevize Cloud can run its project. */
export function resolveTrevizeEnvMode(
  requestedEnvMode: DraftThreadEnvMode,
  isLocalDraftThread: boolean,
  cloudRepository: string | null,
): DraftThreadEnvMode {
  return requestedEnvMode === "cloud" && (!isLocalDraftThread || cloudRepository === null)
    ? "local"
    : requestedEnvMode;
}

/** A cloud draft already has a GitHub repository; the shared helper only knows server modes. */
export function resolveTrevizeSendEnvMode(input: {
  readonly requestedEnvMode: DraftThreadEnvMode;
  readonly isGitRepo: boolean;
  readonly tracksGitRepositories?: boolean;
}): DraftThreadEnvMode {
  if (input.requestedEnvMode === "cloud") return "cloud";
  return resolveSendEnvMode({ ...input, requestedEnvMode: input.requestedEnvMode });
}

export function trevizeReadOnlyBannerItems(
  readOnlyReason: string | undefined,
): ComposerBannerStackItem[] {
  return readOnlyReason === undefined
    ? []
    : [{ id: "read-only", variant: "info", icon: <EyeIcon />, title: readOnlyReason }];
}

/** The browser needs room to be usable, so it keeps its own width across threads. */
export function trevizeRightPanelWidth(
  activeRightPanelKind: string | null,
): { widthStorageKey: string; defaultWidth: number } | undefined {
  return activeRightPanelKind === "preview"
    ? {
        widthStorageKey: BROWSER_PANEL_WIDTH_STORAGE_KEY,
        defaultWidth: BROWSER_PANEL_DEFAULT_WIDTH,
      }
    : undefined;
}

/** The thread header, or a space's own title row in its place. */
export function TrevizeChatHeader({
  titleRow,
  ...props
}: ComponentProps<typeof ChatHeader> & { readonly titleRow: ReactNode }) {
  if (!titleRow) return <ChatHeader {...props} />;
  return (
    <div
      className={cn("flex min-w-0 flex-1 items-center", props.rightPanelOpen ? "pr-10" : "pr-24")}
    >
      {titleRow}
    </div>
  );
}
