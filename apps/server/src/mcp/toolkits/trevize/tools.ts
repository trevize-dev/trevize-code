import {
  OrchestratorMcpFailure,
  TrevizeSandboxArchiveInput,
  TrevizeSandboxArchiveResult,
  TrevizeSandboxStartInput,
  TrevizeSandboxStartResult,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TrevizeSandboxes from "../../../trevize/TrevizeSandboxes.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    TrevizeSandboxes.TrevizeSandboxes,
  ],
};

const SandboxStartTool = Tool.make("t3_sandbox_start", {
  ...shared,
  description:
    "Start a Trevize cloud sandbox with this project's GitHub repository and link it here, to run delegated tasks off this machine. `starting`: run `sleep retryAfterSeconds`, then call again with its `sandboxId` until `ready`. Then `delegate_task` with `target.environmentId`; omit `isolation`. The sandbox clones the default branch: push yours first and name it in `task`. One sandbox runs several tasks. A sleeping one: call again with its `sandboxId` to wake it. Done: `t3_sandbox_archive`.",
  parameters: TrevizeSandboxStartInput,
  success: TrevizeSandboxStartResult,
})
  .annotate(Tool.Title, "Start a cloud sandbox")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

const SandboxArchiveTool = Tool.make("t3_sandbox_archive", {
  ...shared,
  description:
    "Stop a sandbox from `t3_sandbox_start` for good and forget its link. Unpushed work in it is lost. Idle sandboxes sleep on their own.",
  parameters: TrevizeSandboxArchiveInput,
  success: TrevizeSandboxArchiveResult,
})
  .annotate(Tool.Title, "Archive a cloud sandbox")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

/** Trevize-only: kept out of the orchestrator toolkit so upstream syncs don't touch it. */
export const TrevizeToolkit = Toolkit.make(SandboxStartTool, SandboxArchiveTool);
