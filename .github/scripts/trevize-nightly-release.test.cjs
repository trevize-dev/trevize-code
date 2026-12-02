const assert = require("node:assert/strict");
const { test } = require("node:test");

const {
  MINIMUM_RELEASE_GAP_MS,
  assertDefaultBranchRelease,
  readNightlyUpdateFeed,
  resolveNextNightlyRelease,
  shouldReleaseNightly,
} = require("./trevize-nightly-release.cjs");

const NOW = Date.parse("2026-12-02T19:00:00Z");
const SHA = "abcdef1234567890abcdef1234567890abcdef12";

const makeCore = () => {
  const logs = [];
  return { logs, info: (msg) => logs.push(msg) };
};

test("resolveNextNightlyRelease bumps patch above the highest stable trevize-v release", () => {
  const resolved = resolveNextNightlyRelease({
    releases: [
      { tagName: "trevize-v0.2.8", isDraft: false, publishedAt: "2026-12-01T12:00:00Z" },
      { tagName: "trevize-v0.2.7", isDraft: false, publishedAt: "2026-11-30T12:00:00Z" },
      { tagName: "trevize-v0.2.10", isDraft: true, publishedAt: null },
      { tagName: "v0.1.13", isDraft: false, publishedAt: "2026-12-02T01:00:00Z" },
    ],
    runNumber: 42,
    commitSha: SHA,
    now: NOW,
  });

  assert.equal(resolved.version, "0.2.9-nightly.20261202.42");
  assert.equal(resolved.tag, "trevize-v0.2.9-nightly.20261202.42");
  assert.equal(resolved.releaseName, "Trevize Nightly 0.2.9-nightly.20261202.42 (abcdef1)");
  assert.equal(resolved.previousTag, "trevize-v0.2.8");
});

test("resolveNextNightlyRelease prefers the latest nightly as previousTag and respects baseVersionOverride", () => {
  const resolved = resolveNextNightlyRelease({
    releases: [
      { tagName: "trevize-v0.2.8", isDraft: false, publishedAt: "2026-12-01T12:00:00Z" },
      {
        tagName: "trevize-v0.2.9-nightly.20261202.41",
        isDraft: false,
        publishedAt: "2026-12-02T06:00:00Z",
      },
    ],
    runNumber: 42,
    commitSha: SHA,
    baseVersionOverride: "0.3.0",
    now: NOW,
  });

  assert.equal(resolved.version, "0.3.0-nightly.20261202.42");
  assert.equal(resolved.tag, "trevize-v0.3.0-nightly.20261202.42");
  assert.equal(resolved.previousTag, "trevize-v0.2.9-nightly.20261202.41");
});

test("resolveNextNightlyRelease rejects a base version at or below the latest stable release", () => {
  assert.throws(
    () =>
      resolveNextNightlyRelease({
        releases: [
          { tagName: "trevize-v0.2.8", isDraft: false, publishedAt: "2026-12-01T12:00:00Z" },
        ],
        runNumber: 42,
        commitSha: SHA,
        baseVersionOverride: "0.2.8",
        now: NOW,
      }),
    /must be greater than the latest stable Trevize release 0\.2\.8/,
  );
});

test("shouldReleaseNightly releases when no Trevize nightly exists yet", async () => {
  const core = makeCore();
  const ok = await shouldReleaseNightly({
    github: {},
    context: { repo: { owner: "trevize-dev", repo: "trevize-code" }, sha: SHA },
    core,
    releases: [{ tagName: "trevize-v0.2.8", isDraft: false, publishedAt: "2026-12-01T12:00:00Z" }],
    now: NOW,
  });
  assert.equal(ok, true);
});

test("shouldReleaseNightly skips within six hours of the last nightly", async () => {
  const core = makeCore();
  const recent = new Date(NOW - MINIMUM_RELEASE_GAP_MS + 60_000).toISOString();
  const ok = await shouldReleaseNightly({
    github: {},
    context: { repo: { owner: "trevize-dev", repo: "trevize-code" }, sha: SHA },
    core,
    releases: [
      {
        tagName: "trevize-v0.2.9-nightly.20261202.41",
        isDraft: false,
        publishedAt: recent,
      },
    ],
    now: NOW,
  });
  assert.equal(ok, false);
});

test("shouldReleaseNightly skips when main is not ahead of the last nightly", async () => {
  const core = makeCore();
  const old = new Date(NOW - MINIMUM_RELEASE_GAP_MS - 60_000).toISOString();
  const ok = await shouldReleaseNightly({
    github: {
      rest: {
        repos: {
          compareCommitsWithBasehead: async () => ({ data: { status: "identical" } }),
        },
      },
    },
    context: { repo: { owner: "trevize-dev", repo: "trevize-code" }, sha: SHA },
    core,
    releases: [
      {
        tagName: "trevize-v0.2.9-nightly.20261202.41",
        isDraft: false,
        publishedAt: old,
      },
    ],
    now: NOW,
  });
  assert.equal(ok, false);
});

test("shouldReleaseNightly proceeds when six hours passed and main is ahead", async () => {
  const core = makeCore();
  const old = new Date(NOW - MINIMUM_RELEASE_GAP_MS - 60_000).toISOString();
  let seenBasehead = "";
  const ok = await shouldReleaseNightly({
    github: {
      rest: {
        repos: {
          compareCommitsWithBasehead: async ({ basehead }) => {
            seenBasehead = basehead;
            return { data: { status: "ahead" } };
          },
        },
      },
    },
    context: { repo: { owner: "trevize-dev", repo: "trevize-code" }, sha: SHA },
    core,
    releases: [
      {
        tagName: "trevize-v0.2.9-nightly.20261202.41",
        isDraft: false,
        publishedAt: old,
      },
    ],
    now: NOW,
  });
  assert.equal(ok, true);
  assert.equal(seenBasehead, `trevize-v0.2.9-nightly.20261202.41...${SHA}`);
});

test("assertDefaultBranchRelease rejects workflow_dispatch off main", async () => {
  await assert.rejects(
    assertDefaultBranchRelease({
      github: {},
      context: {
        eventName: "workflow_dispatch",
        ref: "refs/heads/feature",
        sha: SHA,
        repo: { owner: "trevize-dev", repo: "trevize-code" },
        payload: { repository: { default_branch: "main" } },
      },
    }),
    /Nightly releases must be dispatched from main/,
  );
});

test("readNightlyUpdateFeed finds trevize-v nightlies in pointer and releases.atom", async () => {
  const tag = "trevize-v0.2.9-nightly.20261202.42";
  const result = await readNightlyUpdateFeed({
    github: {
      graphql: async () => ({
        repository: {
          releases: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              { tagName: tag, isDraft: false, publishedAt: "2026-12-02T19:00:00Z" },
              { tagName: "trevize-v0.2.8", isDraft: false, publishedAt: "2026-12-01T12:00:00Z" },
            ],
          },
        },
      }),
    },
    context: { repo: { owner: "trevize-dev", repo: "trevize-code" } },
    fetch: async (url) => {
      if (url.endsWith("/update-feed/nightly.json")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ tag_name: tag }) };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          `<feed><entry><link href="https://github.com/trevize-dev/trevize-code/releases/tag/${tag}"/></entry></feed>`,
      };
    },
    sleep: async () => {},
  });

  assert.deepEqual(result, {
    tag,
    pointerTag: tag,
    feedTags: [tag],
    feedNightly: tag,
  });
});

test("readNightlyUpdateFeed skips CLI-only nightlies that have no desktop updater manifest", async () => {
  const cliOnlyTag = "trevize-v0.2.9-nightly.20261202.43";
  const desktopTag = "trevize-v0.2.9-nightly.20261202.42";
  const result = await readNightlyUpdateFeed({
    github: {
      graphql: async () => ({
        repository: {
          releases: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                tagName: cliOnlyTag,
                isDraft: false,
                publishedAt: "2026-12-02T20:00:00Z",
                releaseAssets: {
                  nodes: [
                    { name: "SHA256SUMS" },
                    { name: "t3-0.2.9-nightly.20261202.43-linux-x64.tar.gz" },
                  ],
                },
              },
              {
                tagName: desktopTag,
                isDraft: false,
                publishedAt: "2026-12-02T19:00:00Z",
                releaseAssets: {
                  nodes: [{ name: "nightly-mac.yml" }, { name: "SHA256SUMS" }],
                },
              },
            ],
          },
        },
      }),
    },
    context: { repo: { owner: "trevize-dev", repo: "trevize-code" } },
    fetch: async (url) => {
      if (url.endsWith("/update-feed/nightly.json")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ tag_name: desktopTag }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          `<feed><entry><link href="https://github.com/trevize-dev/trevize-code/releases/tag/${desktopTag}"/></entry></feed>`,
      };
    },
    sleep: async () => {},
  });

  assert.equal(result.tag, desktopTag);
  assert.equal(result.pointerTag, desktopTag);
});
