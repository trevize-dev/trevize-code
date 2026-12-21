import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";

import {
  TREVIZE_CLOUD_CONNECTION_ID,
  TREVIZE_CLOUD_ENVIRONMENT_ID,
  TREVIZE_CLOUD_LABEL,
  cloudProjectWorkspaceRoot,
  cloudThreadWorkspaceRoot,
  parseCloudProjectIdFromWorkspaceRoot,
  threadWorktreePath,
} from "./cloudProjection.ts";

describe("cloudProjection", () => {
  it("exports stable Trevize Cloud environment identifiers", () => {
    expect(TREVIZE_CLOUD_ENVIRONMENT_ID).toBe("trevize-cloud");
    expect(TREVIZE_CLOUD_CONNECTION_ID).toBe("trevize:cloud");
    expect(TREVIZE_CLOUD_LABEL).toBe("Trevize Cloud");
  });

  it("formats and parses /trevize/<projectId> workspace roots", () => {
    const root = cloudProjectWorkspaceRoot("proj_acme_123");
    expect(root).toBe("/trevize/proj_acme_123");
    expect(parseCloudProjectIdFromWorkspaceRoot(root)).toBe("proj_acme_123");
    expect(parseCloudProjectIdFromWorkspaceRoot("  /trevize/proj_acme_123/apps/web  ")).toBe(
      "proj_acme_123",
    );
  });

  it("rejects non-trevize paths and invalid project segments", () => {
    expect(parseCloudProjectIdFromWorkspaceRoot("/Users/alice/repo")).toBeNull();
    expect(parseCloudProjectIdFromWorkspaceRoot("/trevize")).toBeNull();
    expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/")).toBeNull();
    expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/.")).toBeNull();
    expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/..")).toBeNull();
    expect(parseCloudProjectIdFromWorkspaceRoot("/trevize/   /nested")).toBeNull();
  });

  it("never reads a cloud thread's sandbox path as a worktree", () => {
    const sandbox = cloudThreadWorkspaceRoot("proj_acme_123", "thread_1");
    expect(sandbox).toBe("/trevize/proj_acme_123/threads/thread_1");
    expect(parseCloudProjectIdFromWorkspaceRoot(sandbox)).toBe("proj_acme_123");
    expect(
      threadWorktreePath({ environmentId: TREVIZE_CLOUD_ENVIRONMENT_ID, worktreePath: sandbox }),
    ).toBeNull();
    expect(
      threadWorktreePath({
        environmentId: EnvironmentId.make("env-laptop"),
        worktreePath: "/worktrees/task",
      }),
    ).toBe("/worktrees/task");
  });
});
