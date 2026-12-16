import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FolderLockIcon, MonitorIcon, SquareTerminalIcon } from "lucide-react";
import { lazy, Suspense, type ReactElement, type ReactNode } from "react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { type RightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { useEnvironmentSupportsRemoteDesktop } from "../state/entities";
import { useEnvironmentScopeDenied } from "../state/session";
import { SpacePanel } from "./SpacePanel";

const DesktopPanel = lazy(() =>
  import("../components/desktop/DesktopPanel").then((module) => ({
    default: module.DesktopPanel,
  })),
);

type TrevizeSurface = Extract<RightPanelSurface, { kind: "space" | "desktop" }>;

export function isTrevizeSurface(surface: RightPanelSurface): surface is TrevizeSurface {
  return surface.kind === "space" || surface.kind === "desktop";
}

/**
 * What the right panel shows in place of upstream's content: the Trevize-only surfaces, and an
 * explanation where a read-only pairing (e.g. a space viewer) may not read files, which diffs
 * need too, or terminals. Null leaves the surface to upstream.
 */
export function useTrevizeSurfaceContent(props: {
  readonly surface: RightPanelSurface | null;
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly visible: boolean;
}): ReactElement | null {
  const { surface, threadRef, environmentId, visible } = props;
  const gt = useGT();
  const filesDenied = useEnvironmentScopeDenied(environmentId, AuthFilesystemReadScope);
  const terminalReadDenied = useEnvironmentScopeDenied(environmentId, AuthTerminalReadScope);
  const terminalOperateDenied = useEnvironmentScopeDenied(environmentId, AuthTerminalOperateScope);
  const remoteDesktopSupported = useEnvironmentSupportsRemoteDesktop(environmentId);
  if (surface === null) return null;
  if (
    filesDenied &&
    (surface.kind === "diff" ||
      surface.kind === "files" ||
      (surface.kind === "file" && !surface.attachment))
  ) {
    return (
      <SurfaceUnavailable
        icon={<FolderLockIcon />}
        title={gt`Files aren't available`}
        description={gt`This connection can't read files or diffs in this environment.`}
      />
    );
  }
  if (terminalReadDenied && terminalOperateDenied && surface.kind === "terminal") {
    return (
      <SurfaceUnavailable
        icon={<SquareTerminalIcon />}
        title={gt`Terminals aren't available`}
        description={gt`This connection can't open or watch terminals in this environment.`}
      />
    );
  }
  switch (surface.kind) {
    case "space":
      return (
        <SpacePanel
          spaceId={surface.spaceId}
          fallbackEnvironmentId={environmentId}
          onOpenFile={(path) => useRightPanelStore.getState().openFile(threadRef, path)}
        />
      );
    case "desktop":
      if (terminalOperateDenied) {
        return (
          <SurfaceUnavailable
            icon={<MonitorIcon />}
            title={gt`Desktop isn't available`}
            description={gt`This connection can't open the remote desktop in this environment.`}
          />
        );
      }
      if (!remoteDesktopSupported) {
        return (
          <SurfaceUnavailable
            icon={<MonitorIcon />}
            title={gt`Desktop isn't available`}
            description={gt`Remote desktop isn't configured on this environment.`}
          />
        );
      }
      return (
        <Suspense fallback={null}>
          <DesktopPanel key={environmentId} environmentId={environmentId} visible={visible} />
        </Suspense>
      );
    default:
      return null;
  }
}

function SurfaceUnavailable(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
}) {
  return (
    <Empty>
      <EmptyMedia variant="icon">{props.icon}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
