import {
  DndContext,
  type DragEndEvent,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import { WORKSPACE_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { InboxIcon, LayersIcon, UserIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "~/commandPaletteBus";
import { shortcutLabelForCommand } from "~/keybindings";
import { cn } from "~/lib/utils";
import { isModelPickerOpen } from "~/modelPickerVisibility";
import { type CommandHandlers, registerCommands } from "~/shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { ScrollArea } from "~/components/ui/scroll-area";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { WorkspaceMark } from "./WorkspaceMark";
import {
  moveWorkspace,
  parseWorkView,
  useWorkView,
  workspaceView,
  type ViewWorkspace,
  type WorkView,
} from "./workView";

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

/** Numbers follow the sidebar's rail, so a workspace keeps its number in Settings. */
function useWorkViewShortcuts(
  /** Returns false for a view the rail does not list. */
  show: (view: WorkView) => boolean,
  enabled: () => boolean,
): void {
  const { workspaces } = useWorkView();
  const press = useEffectEvent((view: WorkView, event: KeyboardEvent) => {
    if (!show(view)) return false;
    event.preventDefault();
    return true;
  });
  const jump = useEffectEvent((index: number, event: KeyboardEvent) => {
    const workspace = workspaces[index];
    return workspace !== undefined && press(workspaceView(workspace.id), event);
  });
  const isEnabled = useEffectEvent(
    () => enabled() && !isCommandPaletteOpen() && !isModelPickerOpen(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the workspace shortcuts with the keydown dispatcher while the rail is mounted
  useEffect(() => {
    const handlers: CommandHandlers = { "workspace.showAll": (event) => press("all", event) };
    for (const [index, command] of WORKSPACE_JUMP_KEYBINDING_COMMANDS.entries()) {
      handlers[command] = (event) => jump(index, event);
    }
    return registerCommands(handlers, { when: () => isEnabled() });
  }, []);
}

function WorkspaceRailItem({
  workspace,
  previousId,
  nextId,
}: {
  readonly workspace: ViewWorkspace;
  readonly previousId: string | undefined;
  readonly nextId: string | undefined;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const number = useWorkView().workspaces.findIndex(({ id }) => id === workspace.id);
  const shortcut = shortcutLabelForCommand(
    keybindings,
    WORKSPACE_JUMP_KEYBINDING_COMMANDS[number] ?? null,
  );
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: workspace.id,
  });
  return (
    <SharedTooltipTrigger
      render={
        <Toggle
          ref={setNodeRef}
          value={workspaceView(workspace.id)}
          aria-label={workspace.name}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          className={cn("size-9 sm:size-9", isDragging && "z-10")}
          style={{ transform: CSS.Translate.toString(transform), transition }}
          {...listeners}
          onKeyDown={(event) => {
            if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
            event.preventDefault();
            const targetId = event.key === "ArrowUp" ? previousId : nextId;
            if (targetId !== undefined) moveWorkspace(workspace.id, targetId);
          }}
        />
      }
      label={shortcut ? `${workspace.name} · ${shortcut}` : workspace.name}
      side="right"
      disabled={isDragging}
    >
      <WorkspaceMark workspace={workspace} size="lg" />
    </SharedTooltipTrigger>
  );
}

/** The workspaces, dragged into the order this device keeps. */
function WorkspaceRailItems({ workspaces }: { readonly workspaces: ReadonlyArray<ViewWorkspace> }) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    // A swipe scrolls the rail, so touch picks a workspace up with a long press.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over !== null) moveWorkspace(String(active.id), String(over.id));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={workspaces.map(({ id }) => id)}
        strategy={verticalListSortingStrategy}
      >
        {/* Its own box, so a drag stays below the fixed views. */}
        <div className="flex flex-col gap-0.5 *:focus-visible:z-10 *:pointer-coarse:after:min-h-auto">
          {workspaces.map((workspace, index) => (
            <WorkspaceRailItem
              key={workspace.id}
              workspace={workspace}
              previousId={workspaces[index - 1]?.id}
              nextId={workspaces[index + 1]?.id}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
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
  shortcutsEnabled = () => true,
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
  /** Read when a workspace shortcut is pressed. */
  readonly shortcutsEnabled?: () => boolean;
}) {
  const gt = useGT();
  const allWorkShortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "workspace.showAll",
  );
  useWorkViewShortcuts((view) => {
    // Settings lists only the workspaces with settings to show, and never All work.
    const listed =
      view === "all" ? includeAllWork : workspaces.some(({ id }) => workspaceView(id) === view);
    if (listed && view !== value) onValueChange(view);
    return listed;
  }, shortcutsEnabled);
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
            <RailItem
              value="all"
              label={gt`All work`}
              tooltip={allWorkShortcut ? `${gt`All work`} · ${allWorkShortcut}` : gt`All work`}
            >
              <LayersIcon />
            </RailItem>
          ) : null}
          {includePersonal ? (
            <RailItem value="personal" label={gt`Personal`}>
              <UserIcon />
            </RailItem>
          ) : null}
          {workspaces.length > 0 ? <WorkspaceRailItems workspaces={workspaces} /> : null}
        </ToggleGroup>
      </ScrollArea>
    </div>
  );
}
