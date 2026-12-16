import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useState } from "react";

import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { useProjectWorkspaceMark, useWorkView, type ViewWorkspace } from "./workView";

// Solid, so a workspace never reads as one of the tinted space badges.
const TONES = [
  "bg-indigo-600",
  "bg-emerald-700",
  "bg-rose-600",
  "bg-sky-700",
  "bg-amber-700",
  "bg-violet-600",
] as const;

// The small two sit beside a project icon, so they share its box and corners.
const SHAPES = {
  xs: "size-3 rounded-[25%] text-5xs",
  sm: "size-4 rounded-[25%] text-4xs",
  lg: "size-6 rounded-md text-2xs",
};

/** A workspace's logo, or its initials on its own color while it has none that loads. */
export function WorkspaceMark({
  workspace,
  size = "sm",
}: {
  readonly workspace: ViewWorkspace;
  readonly size?: keyof typeof SHAPES;
}) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const shape = SHAPES[size];
  if (workspace.logo && workspace.logo !== failedLogo) {
    const { logo } = workspace;
    return (
      <img
        src={logo}
        alt=""
        draggable={false}
        className={cn("shrink-0 bg-white object-cover", shape)}
        onError={() => setFailedLogo(logo)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center leading-none font-semibold text-white",
        shape,
        TONES[workspace.tone % TONES.length],
      )}
    >
      {TrevizeSpaces.spaceInitials(workspace.name)}
    </span>
  );
}

export function NamedWorkspaceMark({ workspace }: { readonly workspace: ViewWorkspace }) {
  return (
    <SharedTooltipTrigger
      render={<span role="img" aria-label={workspace.name} className="inline-flex shrink-0" />}
      label={workspace.name}
    >
      <WorkspaceMark workspace={workspace} />
    </SharedTooltipTrigger>
  );
}

interface ProjectWorkspaceProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

const projectKeyOf = ({ environmentId, projectId }: ProjectWorkspaceProps) =>
  scopedProjectKey(scopeProjectRef(environmentId, projectId));

/** Whose project this is, where the list mixes workspaces. Renders nothing anywhere else. */
export function ProjectWorkspaceMark(props: ProjectWorkspaceProps) {
  const workspace = useProjectWorkspaceMark(projectKeyOf(props));
  return workspace === null ? null : <NamedWorkspaceMark workspace={workspace} />;
}

/** The same answer spelled out, for a thread's hover card. */
export function ProjectWorkspaceLine(props: ProjectWorkspaceProps) {
  const workspace = useProjectWorkspaceMark(projectKeyOf(props));
  if (workspace === null) return null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <WorkspaceMark workspace={workspace} size="xs" />
      <div className="min-w-0 truncate text-foreground/75">{workspace.name}</div>
    </div>
  );
}

export function SpaceWorkspaceMark({ workspaceId }: { readonly workspaceId: string }) {
  const { view, workspaces } = useWorkView();
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
  if (view !== "all" || workspaces.length < 2 || workspace === undefined) return null;
  return <NamedWorkspaceMark workspace={workspace} />;
}
