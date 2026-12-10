import { describe, expect, it } from "@effect/vitest";
import {
  IsoDateTime,
  ProjectId,
  SourceControlProviderKind,
  type OrchestrationProjectShell,
} from "@t3tools/contracts";
import type { PullRequestProviderApi } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import {
  PullRequestFilesViewedStore,
  PullRequestProjectSource,
  PullRequestRepositoryIdentityResolver,
  PullRequestSettingsSource,
  PullRequestSourceControlProviderResolver,
} from "./ports.ts";
import { PullRequestProviderRegistry, fromProviders } from "./PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "./PullRequestReadCache.ts";
import * as PullRequestService from "./PullRequestService.ts";

const GITHUB = SourceControlProviderKind.make("github");
const PROJECT_ID = ProjectId.make("proj_standalone_1");
const NOW_ISO = IsoDateTime.make("2026-10-01T12:00:00.000Z");

const PROJECT_SHELL: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Acme App",
  workspaceRoot: "/virtual/acme-app",
  repositoryIdentity: {
    canonicalKey: "github.com/acme/app",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/acme/app.git",
    },
    displayName: "acme/app",
    provider: GITHUB,
    owner: "acme",
    name: "app",
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: NOW_ISO,
  updatedAt: NOW_ISO,
};

function makeFakeGitHubProvider(): PullRequestProviderApi {
  return {
    kind: GITHUB,
    capabilities: {
      diff: true,
      comment: true,
      actions: ["merge", "close", "reopen"],
      mergeMethods: ["merge", "squash", "rebase"],
      deleteBranch: true,
      updateMethods: ["merge", "rebase"],
      search: true,
      reactions: true,
      mentions: true,
      referenceSigils: ["#"],
      viewedFiles: "environment",
      reviewers: { request: true, listCandidates: true },
      review: {
        inlineComment: true,
        rangeComment: true,
        reply: true,
        resolve: true,
        verdicts: ["comment", "approve", "request-changes"],
      },
    },
    getViewer: () => Effect.succeed("octocat"),
    listChangeRequests: () =>
      Effect.succeed({
        items: [
          {
            number: 42,
            title: "Extract standalone pull request service",
            state: "open",
            isDraft: false,
            url: "https://github.com/acme/app/pull/42",
            author: { login: "octocat", name: null, avatarUrl: null },
            headBranch: "feat/extract-pr",
            baseBranch: "main",
            mergeability: "mergeable",
            additions: 10,
            deletions: 2,
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            reviewRequestLogins: [],
            labels: [],
          },
        ],
        truncated: false,
        continues: false,
      }),
    getChangeRequest: () => Effect.die("unused"),
    getChangeRequestActivity: () => Effect.die("unused"),
    getViewerPermissions: () => Effect.die("unused"),
    getDiff: () => Effect.die("unused"),
    getFileRevisions: () =>
      Effect.succeed({
        revisions: new Map([["src/index.ts", "blob-sha-1"]]),
        complete: true,
      }),
    runAction: () => Effect.die("unused"),
    comment: () => Effect.die("unused"),
    submitReview: () => Effect.die("unused"),
    listReviewerCandidates: () => Effect.die("unused"),
    setReviewerRequest: () => Effect.die("unused"),
    replyToThread: () => Effect.die("unused"),
    setReaction: () => Effect.die("unused"),
    setThreadResolution: () => Effect.die("unused"),
  };
}

let randomCounter = 0;
const testSecureRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => {
    randomCounter += 1;
    return new Uint8Array(size).fill(randomCounter % 256);
  }),
);
const testDigest = Layer.succeed(
  Digest.Digest,
  Digest.Digest.of({
    digest: (_algorithm, data) =>
      Effect.promise(
        async () => new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data))),
      ),
    digestHex: (_algorithm, data) =>
      Effect.promise(async () =>
        Hex.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data)))),
      ),
  }),
);

describe("PullRequestService (standalone)", () => {
  it.effect("lists pull requests and tracks viewed files using narrow ports and memory cache", () =>
    Effect.gen(function* () {
      const service = yield* PullRequestService.PullRequestService;

      const list = yield* service.list({ state: "open" });
      expect(list.entries).toHaveLength(1);
      expect(list.entries[0]?.number).toBe(42);
      expect(list.entries[0]?.repository).toBe("acme/app");
      expect(list.entries[0]?.projectId).toBe(PROJECT_ID);

      const ref = {
        projectId: PROJECT_ID,
        repository: "acme/app",
        host: "github.com",
        number: 42,
      };
      yield* service.setFilesViewed({
        ...ref,
        files: [{ path: "src/index.ts", viewed: true }],
      });
      const viewed = yield* service.filesViewed(ref);
      expect(viewed).toEqual({
        files: [{ path: "src/index.ts", state: "viewed" }],
        truncated: false,
      });
    }).pipe(
      Effect.provide(
        PullRequestService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(PullRequestProjectSource, {
                topologyRevision: Effect.succeed(1),
                getShell: (projectId) =>
                  Effect.succeed(
                    projectId === PROJECT_ID ? Option.some(PROJECT_SHELL) : Option.none(),
                  ),
                listShells: () => Effect.succeed([PROJECT_SHELL]),
              }),
              PullRequestSettingsSource.layerDefault,
              PullRequestRepositoryIdentityResolver.layerNoop,
              PullRequestSourceControlProviderResolver.layerNoop,
              PullRequestFilesViewedStore.layerMemory,
              PullRequestReadCache.layerMemory.pipe(
                Layer.provide(Layer.mergeAll(testSecureRandom, testDigest)),
              ),
              SourceControlRateLimit.layer,
              testSecureRandom,
              Layer.succeed(PullRequestProviderRegistry, fromProviders([makeFakeGitHubProvider()])),
            ),
          ),
        ),
      ),
    ),
  );
});
