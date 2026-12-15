import {
  EnvironmentId,
  ProjectId,
  type ServerConfig,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentProject } from "../state/models.ts";
import { TrevizeApiError } from "./api.ts";
import {
  CloudHandoffSandboxError,
  INITIAL_CLOUD_HANDOFF_DIALOG_STATE,
  createContinueInCloudCommand,
  projectsForCloudHandoffWorkspace,
  reduceCloudHandoffDialogState,
  resolveCloudHandoffError,
  validateCloudHandoffDestination,
} from "./cloudHandoff.ts";
import { TrevizeCloudSync } from "./sync.ts";

const LOCAL = EnvironmentId.make("local");
const SANDBOX = EnvironmentId.make("sandbox");

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const sandboxConfig = (threadImport: boolean) =>
  ({ environment: { capabilities: { threadImport } } }) as unknown as ServerConfig;

const project = (id: string, canonicalKey: string) =>
  ({
    id: ProjectId.make(id),
    environmentId: SANDBOX,
    repositoryIdentity: { canonicalKey },
  }) as unknown as EnvironmentProject;

function setup(options: {
  readonly threadImport: boolean;
  readonly prepare?: Effect.Effect<never, TrevizeApiError>;
  readonly link?: Effect.Effect<void, Refused>;
  readonly start?: Effect.Effect<void, Refused>;
}) {
  const archived: Array<EnvironmentId> = [];
  const linked: Array<unknown> = [];
  const started: Array<unknown> = [];
  const prepared: Array<unknown> = [];
  const runtime = Atom.runtime(
    Layer.succeed(TrevizeCloudSync, {
      prepareHandoff: (input: unknown) =>
        Effect.sync(() => {
          prepared.push(input);
        }).pipe(
          Effect.andThen(
            options.prepare ??
              Effect.succeed({
                environmentId: SANDBOX,
                label: "Sandbox",
                url: "https://sandbox.example.test",
                pairingCode: "code",
              }),
          ),
        ),
      archiveSession: (environmentId: EnvironmentId) =>
        Effect.sync(() => void archived.push(environmentId)),
    } as unknown as TrevizeCloudSync["Service"]),
  );
  const command = createContinueInCloudCommand(runtime, {
    peerLinks: {
      link: {
        label: "link",
        run: (_registry, target) =>
          Effect.sync(() => void linked.push(target)).pipe(
            Effect.andThen(options.link ?? Effect.void),
          ),
      },
    },
    threadHandoff: {
      start: {
        label: "start",
        run: (_registry, target) =>
          Effect.sync(() => void started.push(target)).pipe(
            Effect.andThen(options.start ?? Effect.void),
          ),
      },
    },
    serverConfigsAtom: Atom.make(new Map([[SANDBOX, sandboxConfig(options.threadImport)]])),
    // The sandbox's workspace holds several repositories.
    projectsAtom: Atom.make([
      project("api", "github.com/acme/api"),
      project("app", "github.com/acme/app"),
    ]),
  });
  const run = command.run(AtomRegistry.make(), {
    threadRef: { environmentId: LOCAL, threadId: ThreadId.make("thread") },
    repository: "acme/app",
    repositoryKey: "github.com/acme/app",
    title: "Fix the login",
    workspaceId: "ws_acme",
    projectId: "proj_acme_app",
    turnItemId: TurnItemId.make("request"),
  });
  return { run, archived, linked, started, prepared };
}

describe("createContinueInCloudCommand", () => {
  it.effect("links the sandbox and moves the thread into its repository's project", () =>
    Effect.gen(function* () {
      const { run, archived, linked, started, prepared } = setup({ threadImport: true });
      yield* run;
      expect(prepared).toEqual([
        expect.objectContaining({
          repository: "acme/app",
          title: "Fix the login",
          workspaceId: "ws_acme",
          projectId: "proj_acme_app",
        }),
      ]);
      expect(linked).toEqual([
        {
          environmentId: LOCAL,
          input: expect.objectContaining({
            url: "https://sandbox.example.test",
            pairingCode: "code",
            access: "full-access",
            expectedEnvironmentId: SANDBOX,
          }),
        },
      ]);
      expect(started).toEqual([
        {
          environmentId: LOCAL,
          input: {
            threadId: ThreadId.make("thread"),
            environmentId: SANDBOX,
            projectId: ProjectId.make("app"),
            turnItemId: TurnItemId.make("request"),
          },
        },
      ]);
      expect(archived).toEqual([]);
    }),
  );

  it.effect("archives a sandbox the thread never reached, keeps one only the move failed on", () =>
    Effect.gen(function* () {
      const outdated = setup({ threadImport: false });
      expect(yield* Effect.flip(outdated.run)).toEqual(
        new CloudHandoffSandboxError({ reason: "outdated" }),
      );
      expect(outdated.linked).toEqual([]);
      expect(outdated.archived).toEqual([SANDBOX]);

      const unlinked = setup({ threadImport: true, link: Effect.fail(new Refused()) });
      expect(Exit.isFailure(yield* Effect.exit(unlinked.run))).toBe(true);
      expect(unlinked.started).toEqual([]);
      expect(unlinked.archived).toEqual([SANDBOX]);

      const unmoved = setup({ threadImport: true, start: Effect.fail(new Refused()) });
      expect(Exit.isFailure(yield* Effect.exit(unmoved.run))).toBe(true);
      expect(unmoved.archived).toEqual([]);
    }),
  );

  it.effect(
    "stops before linking or transferring when prepareHandoff fails with 400 project_repository_mismatch or 403",
    () =>
      Effect.gen(function* () {
        const mismatchError = new TrevizeApiError({
          reason: "request",
          status: 400,
          code: "project_repository_mismatch",
          message: "Repository acme/app does not belong to project proj_acme_app.",
        });
        const mismatch = setup({
          threadImport: true,
          prepare: Effect.fail(mismatchError),
        });
        expect(yield* Effect.flip(mismatch.run)).toEqual(mismatchError);
        expect(mismatch.linked).toEqual([]);
        expect(mismatch.started).toEqual([]);
        expect(mismatch.archived).toEqual([]);

        const forbiddenError = new TrevizeApiError({
          reason: "unauthorized",
          status: 403,
          code: "forbidden",
          message: "You do not have access to this project.",
        });
        const forbidden = setup({
          threadImport: true,
          prepare: Effect.fail(forbiddenError),
        });
        expect(yield* Effect.flip(forbidden.run)).toEqual(forbiddenError);
        expect(forbidden.linked).toEqual([]);
        expect(forbidden.started).toEqual([]);
        expect(forbidden.archived).toEqual([]);
      }),
  );
});

describe("validateCloudHandoffDestination", () => {
  const workspaces = [
    { id: "ws_acme", slug: "acme", name: "Acme" },
    { id: "ws_beacon", slug: "beacon", name: "Beacon" },
  ];
  const projects = [
    { id: "proj_acme", workspaceId: "ws_acme", name: "Acme Checkout" },
    { id: "proj_beacon", workspaceId: "ws_beacon", name: "Beacon Core" },
  ];

  it("requires explicit destination workspace and project selection", () => {
    expect(
      validateCloudHandoffDestination({
        workspaceId: null,
        projectId: null,
        workspaces,
        projects,
      }),
    ).toEqual({ valid: false, reason: "workspace_required" });

    expect(
      validateCloudHandoffDestination({
        workspaceId: "ws_beacon",
        projectId: null,
        workspaces,
        projects,
      }),
    ).toEqual({ valid: false, reason: "project_required" });

    expect(
      validateCloudHandoffDestination({
        workspaceId: "ws_revoked",
        projectId: "proj_beacon",
        workspaces,
        projects,
      }),
    ).toEqual({ valid: false, reason: "workspace_unavailable" });
  });

  it("rejects cross-workspace project mismatches and accepts matched workspace + project", () => {
    expect(
      validateCloudHandoffDestination({
        workspaceId: "ws_acme",
        projectId: "proj_beacon",
        workspaces,
        projects,
      }),
    ).toEqual({ valid: false, reason: "project_workspace_mismatch" });

    expect(projectsForCloudHandoffWorkspace(projects, "ws_beacon")).toEqual([
      { id: "proj_beacon", workspaceId: "ws_beacon", name: "Beacon Core" },
    ]);
    expect(projectsForCloudHandoffWorkspace(projects, null)).toEqual([]);

    expect(
      validateCloudHandoffDestination({
        workspaceId: "ws_beacon",
        projectId: "proj_beacon",
        workspaces,
        projects,
      }),
    ).toEqual({
      valid: true,
      workspace: { id: "ws_beacon", slug: "beacon", name: "Beacon" },
      project: { id: "proj_beacon", workspaceId: "ws_beacon", name: "Beacon Core" },
    });
  });
});

describe("cloud handoff dialog error state", () => {
  it("surfaces 400 project_repository_mismatch as a clear dialog error without accepting", () => {
    const submitting = reduceCloudHandoffDialogState(INITIAL_CLOUD_HANDOFF_DIALOG_STATE, {
      type: "submit",
    });
    expect(submitting).toEqual({ status: "creating", error: null });

    const withServerMessage = reduceCloudHandoffDialogState(submitting, {
      type: "failed",
      error: new TrevizeApiError({
        reason: "request",
        status: 400,
        code: "project_repository_mismatch",
        message: "Repository acme/app is not part of the chosen project.",
      }),
    });
    expect(withServerMessage).toEqual({
      status: "error",
      error: {
        kind: "project_repository_mismatch",
        message: "Repository acme/app is not part of the chosen project.",
      },
    });

    const withBareCode = resolveCloudHandoffError(
      new TrevizeApiError({
        reason: "request",
        status: 400,
        code: "project_repository_mismatch",
        message: "project_repository_mismatch",
      }),
    );
    expect(withBareCode.kind).toBe("project_repository_mismatch");
    expect(withBareCode.message).toContain("does not match this thread's repository");

    const reset = reduceCloudHandoffDialogState(withServerMessage, {
      type: "destinationChanged",
    });
    expect(reset).toEqual(INITIAL_CLOUD_HANDOFF_DIALOG_STATE);
  });

  it("surfaces 403 rejections as a clear dialog error and advances only once starting", () => {
    const submitting = reduceCloudHandoffDialogState(INITIAL_CLOUD_HANDOFF_DIALOG_STATE, {
      type: "submit",
    });

    const forbidden = reduceCloudHandoffDialogState(submitting, {
      type: "failed",
      error: new TrevizeApiError({
        reason: "unauthorized",
        status: 403,
        message: "Trevize answered with HTTP 403.",
      }),
    });
    expect(forbidden.status).toBe("error");
    expect(forbidden.error?.kind).toBe("forbidden");
    expect(forbidden.error?.message).toContain("permission");

    const accepted = reduceCloudHandoffDialogState(submitting, {
      type: "stage",
      stage: "starting",
    });
    expect(accepted).toEqual({ status: "accepted", error: null });
  });
});
