import { useGT } from "gt-react";
import { InboxIcon, LayersIcon, UserIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { WorkspaceMark } from "./WorkspaceMark";
import { parseWorkView, workspaceView, type ViewWorkspace, type WorkView } from "./workView";

function RailItem({
  value,
  label,
  tooltip = label,
  children,
}: {
  readonly value: WorkView;
  readonly label: string;
  readonly tooltip?: string;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={<Toggle value={value} aria-label={label} className="size-9 sm:size-9" />}
      label={tooltip}
      side="right"
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Picks whose work the sidebar lists, or whose settings show. It never decides where work runs. */
export function WorkRail({
  label,
  includeInbox = false,
  inboxCount = 0,
  includeAllWork,
  includePersonal = true,
  workspaces,
  value,
  onValueChange,
  leading,
}: {
  readonly label: string;
  /** Shown above the views, outside the group: an action, not a view. */
  readonly leading?: ReactNode;
  readonly includeInbox?: boolean;
  readonly inboxCount?: number;
  readonly includeAllWork: boolean;
  readonly includePersonal?: boolean;
  readonly workspaces: ReadonlyArray<ViewWorkspace>;
  readonly value: WorkView;
  readonly onValueChange: (view: WorkView) => void;
}) {
  const gt = useGT();
  const inboxLabel = inboxCount > 0 ? gt`Inbox (${{ count: inboxCount }})` : gt`Inbox`;
  return (
    <div className="w-12 shrink-0 border-e border-sidebar-border">
      <ScrollArea hideScrollbars focusRing={false}>
        {leading ? <div className="mt-2 flex justify-center">{leading}</div> : null}
        <ToggleGroup
          aria-label={label}
          orientation="vertical"
          variant="default"
          size="sm"
          className={cn("mx-auto my-2 flex-col", leading && "mt-1")}
          value={[value]}
          onValueChange={([next]) => {
            // Pressing the view already on screen leaves it there.
            if (next !== undefined) onValueChange(parseWorkView(next));
          }}
        >
          {includeInbox ? (
            <RailItem value="inbox" label={inboxLabel} tooltip={gt`Inbox`}>
              <InboxIcon />
              {inboxCount > 0 ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-0.5 right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-none font-semibold text-primary-foreground tabular-nums ring-1 ring-sidebar"
                >
                  {inboxCount > 99 ? "99+" : inboxCount}
                </span>
              ) : null}
            </RailItem>
          ) : null}
          {includeAllWork ? (
            <RailItem value="all" label={gt`All work`}>
              <LayersIcon />
            </RailItem>
          ) : null}
          {includePersonal ? (
            <RailItem value="personal" label={gt`Personal`}>
              <UserIcon />
            </RailItem>
          ) : null}
          {workspaces.map((workspace) => (
            <RailItem key={workspace.id} value={workspaceView(workspace.id)} label={workspace.name}>
              <WorkspaceMark workspace={workspace} size="lg" />
            </RailItem>
          ))}
        </ToggleGroup>
      </ScrollArea>
    </div>
  );
}
