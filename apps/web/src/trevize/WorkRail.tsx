import { useGT } from "gt-react";
import { LayersIcon, UserIcon } from "lucide-react";
import type { ReactNode } from "react";

import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { WorkspaceMark } from "./WorkspaceMark";
import { parseWorkView, workspaceView, type ViewWorkspace, type WorkView } from "./workView";

function RailItem({
  value,
  label,
  children,
}: {
  readonly value: WorkView;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={<Toggle value={value} aria-label={label} className="size-9 sm:size-9" />}
      label={label}
      side="right"
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Picks whose work the sidebar lists, or whose settings show. It never decides where work runs. */
export function WorkRail({
  label,
  includeAllWork,
  workspaces,
  value,
  onValueChange,
}: {
  readonly label: string;
  readonly includeAllWork: boolean;
  readonly workspaces: ReadonlyArray<ViewWorkspace>;
  readonly value: WorkView;
  readonly onValueChange: (view: WorkView) => void;
}) {
  const gt = useGT();
  return (
    <div className="w-12 shrink-0 border-e border-sidebar-border">
      <ScrollArea hideScrollbars focusRing={false}>
        <ToggleGroup
          aria-label={label}
          orientation="vertical"
          variant="default"
          size="sm"
          className="mx-auto my-2 flex-col"
          value={[value]}
          onValueChange={([next]) => {
            // Pressing the view already on screen leaves it there.
            if (next !== undefined) onValueChange(parseWorkView(next));
          }}
        >
          {includeAllWork ? (
            <RailItem value="all" label={gt`All work`}>
              <LayersIcon />
            </RailItem>
          ) : null}
          <RailItem value="personal" label={gt`Personal`}>
            <UserIcon />
          </RailItem>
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
