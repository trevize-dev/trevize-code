import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadImportInput,
  type ProjectId,
  type ProjectTrackedFolder,
  type ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { deletePendingAttachment } from "../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import {
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import type * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { projectFolders } from "../../workspace/WorkspaceFolders.ts";
import { resolveWorktreesDirectory } from "../../worktreesDirectory.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffScratch from "./HandoffScratch.ts";

/** Where a bundle lands and how its checkout is made. */
interface BundleTarget {
  readonly projectId: ProjectId;
  readonly project: {
    readonly workspaceRoot: string;
    readonly trackedFolders?: ReadonlyArray<ProjectTrackedFolder> | undefined;
  };
  readonly handoffId: string;
  readonly fenced: boolean;
  readonly subagentBranches?: OrchestratorMcpThreadImportInput["subagentBranches"];
}

interface BundleRefs {
  readonly branch: string | null;
  readonly tip: string;
  readonly snapshot: string;
  readonly repository?: string | undefined;
}

/**
 * The checkout a handed-off thread works in here: its uploaded bundle, applied in a
 * new worktree of the project's repository with the bundle's key (the project folder
 * or one it holds). A move spends its pending upload once, only when creating the
 * destination thread; a failed import undoes the rest.
 */
export class HandoffImport extends Context.Service<
  HandoffImport,
  {
    readonly destination: (
      input: OrchestratorMcpThreadImportInput,
      uploadOwner: string,
    ) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspace?: (
          threadId: ThreadId,
        ) => Effect.Effect<ThreadImportService.ImportedWorkspace, OrchestratorMcpFailure>;
      },
      OrchestratorMcpFailure,
      ManagedProjectFolders.ManagedProjectFolders
    >;
    readonly applyBundle: (
      input: BundleTarget & {
        readonly uploadOwner: string;
        readonly bundle: BundleRefs & { readonly attachmentId: string };
      },
    ) => Effect.Effect<ThreadImportService.ImportedWorkspace, OrchestratorMcpFailure>;
    /** The same, from a bundle file this environment fetched itself, as a pulled move does. */
    readonly applyBundleFile: (
      input: BundleTarget & { readonly bundlePath: string; readonly bundle: BundleRefs },
    ) => Effect.Effect<ThreadImportService.ImportedWorkspace, OrchestratorMcpFailure>;
  }
>()("t3/peer/handoff/HandoffImport") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const git = yield* HandoffGit.HandoffGit;
  const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;

  /** The project's repository with `key`, else the project folder as before keys were sent. */
  const repositoryRoot = Effect.fn("HandoffImport.repositoryRoot")(function* (
    project: BundleTarget["project"],
    key: string | undefined,
  ) {
    const matches = (folder: string) =>
      identities.resolve(folder).pipe(
        Effect.orElseSucceed(() => null),
        Effect.map((identity) => identity?.canonicalKey === key),
      );
    if (key === undefined || (yield* matches(project.workspaceRoot))) return project.workspaceRoot;
    const folders = yield* projectFolders({
      workspaceRoot: project.workspaceRoot,
      trackedFolders: project.trackedFolders ?? [],
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    for (const folder of folders) {
      if (yield* matches(folder.path)) return folder.path;
    }
    return project.workspaceRoot;
  });

  const applyBundleFile: HandoffImport["Service"]["applyBundleFile"] = Effect.fn(
    "HandoffImport.applyBundleFile",
  )(function* (input) {
    const currentSettings = yield* settings.getSettings.pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the settings read error is not shown to the agent
          new OrchestratorMcpFailure({
            // Known pre-import failure: let the source thread fail cleanly instead of retrying forever.
            code: "invalid_request",
            message: "Could not read server settings for this project. Try moving again.",
          }),
      ),
    );
    const worktreesSetting = currentSettings.worktreesDirectory;
    const submodules = resolveProjectSettings(currentSettings, input.projectId).settings
      .worktreeSubmodules;
    const parent = resolveWorktreesDirectory(
      worktreesSetting,
      config.worktreesDir,
      path,
      yield* HostProcess.HomeDirectory,
    );
    if (parent === null) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "This environment's worktree location is not usable. Fix it in Settings → Storage.",
      });
    }
    // Thread worktree paths are stored trimmed, so the folder must not end in whitespace the branch
    // keeps. A branch like "\u00a0.\u00a0" trims to ".", which would name the parent itself.
    const trimmed = (input.bundle.branch ?? "").replace(/\//g, "-").trim();
    const name = trimmed === "" || trimmed === "." ? `handoff-${input.handoffId}` : trimmed;
    const repoRoot = yield* repositoryRoot(input.project, input.bundle.repository);
    const preferred = path.join(parent, path.basename(repoRoot), name);
    // An earlier move of the same branch may still have its checkout there.
    const worktreePath = (yield* fileSystem
      .exists(preferred)
      .pipe(Effect.orElseSucceed(() => true)))
      ? `${preferred}-${input.handoffId.slice(0, 8)}`
      : preferred;
    const applied = yield* git
      .apply({
        repoRoot,
        worktreePath,
        handoffId: input.handoffId,
        bundlePath: input.bundlePath,
        branch: input.bundle.branch,
        tip: input.bundle.tip,
        snapshot: input.bundle.snapshot,
        submodules,
        fenced: input.fenced,
        extras: input.subagentBranches,
      })
      .pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              // Git setup failures occur before the imported thread is written.
              code: "invalid_request",
              message: error.message,
            }),
        ),
      );
    return {
      worktreePath,
      branch: applied.branch,
      undo: applied.undo,
    } satisfies ThreadImportService.ImportedWorkspace;
  });

  const pendingUpload = Effect.fn("HandoffImport.pendingUpload")(function* (
    attachmentId: string,
    uploadOwner: string,
  ) {
    if (parseThreadSegmentFromAttachmentId(attachmentId) !== "pending") {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The file must be a pending upload from t3_attachment_prepare_upload.",
      });
    }
    if (!uploadOwners.owns(attachmentId, uploadOwner)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "Only the caller that prepared a pending upload can import it.",
      });
    }
    const bundlePath = resolveAttachmentPathById({
      attachmentsDir: config.attachmentsDir,
      attachmentId,
    });
    if (bundlePath === null) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The upload was not found. Upload it again.",
      });
    }
    const cleanupPendingUpload = deletePendingAttachment(attachmentId).pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.ignore,
      Effect.andThen(uploadOwners.forget(attachmentId)),
    );
    return { bundlePath, cleanupPendingUpload };
  });

  const destination: HandoffImport["Service"]["destination"] = Effect.fn(
    "HandoffImport.destination",
  )(function* (input, uploadOwner) {
    const { scratch } = input;
    if (scratch === undefined) {
      if (input.projectId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A move needs a project or a No project folder.",
        });
      return { projectId: input.projectId };
    }
    if (
      input.projectId !== undefined ||
      input.bundle !== undefined ||
      input.worktreePath !== undefined ||
      input.branch !== undefined ||
      input.subagentBranches !== undefined
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "A No project move picks its own folder and cannot include a Git checkout.",
      });
    }
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const unavailable = (error: ManagedProjectFolders.ScratchError) =>
      new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });
    const { projectId } = yield* folders.ensureScratchProject.pipe(Effect.mapError(unavailable));
    const workspace = Effect.fn("HandoffImport.applyScratch")(function* (threadId: ThreadId) {
      const { bundlePath, cleanupPendingUpload } = yield* pendingUpload(scratch, uploadOwner);
      return yield* Effect.gen(function* () {
        const folder = yield* folders
          .folderForThread({ projectId, threadId, text: input.title })
          .pipe(Effect.mapError(unavailable));
        if (Option.isNone(folder))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Could not create a No project folder.",
          });
        const undo = fileSystem.remove(folder.value, { recursive: true }).pipe(Effect.ignore);
        yield* HandoffScratch.unpack(bundlePath, folder.value).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.onError(() => undo),
        );
        return { worktreePath: folder.value, branch: null, undo };
      }).pipe(Effect.ensuring(cleanupPendingUpload));
    });
    return { projectId, workspace };
  });

  const applyBundle: HandoffImport["Service"]["applyBundle"] = Effect.fn(
    "HandoffImport.applyBundle",
  )(function* (input) {
    const { bundlePath, cleanupPendingUpload } = yield* pendingUpload(
      input.bundle.attachmentId,
      input.uploadOwner,
    );
    return yield* applyBundleFile({ ...input, bundlePath }).pipe(
      Effect.ensuring(cleanupPendingUpload),
    );
  });

  return HandoffImport.of({ applyBundle, applyBundleFile, destination });
});

export const layer = Layer.effect(HandoffImport, make).pipe(
  Layer.provide(PendingUploadOwners.layer),
);
