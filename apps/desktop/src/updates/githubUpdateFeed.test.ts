import * as NodeModule from "node:module";

import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { describe, expect, it } from "vite-plus/test";

type ProviderArgs = ConstructorParameters<typeof GitHubProvider>;

// electron-updater's own dependency, which apps/desktop does not declare.
const semver = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
)("semver") as { parse: (version: string) => ProviderArgs[1]["currentVersion"] };

const REPO = "/pingdotgg/t3code";
const nightly = (build: number) => `v0.1.10-nightly.20261112.${build}`;

const atomFeed = (tags: ReadonlyArray<string>) =>
  `<feed xmlns="http://www.w3.org/2005/Atom">${tags
    .map(
      (tag) =>
        `<entry><link rel="alternate" type="text/html" href="https://github.com${REPO}/releases/tag/${tag}"/><title>${tag}</title><content type="html">${tag} feed notes</content></entry>`,
    )
    .join("")}</feed>`;

/**
 * The release a nightly install on `currentVersion` is offered when GitHub serves this feed, this
 * `update-feed` pointer, and this newest nightly from the REST API scan.
 */
const offeredRelease = async (
  feedTags: ReadonlyArray<string>,
  pointerTag: string | undefined,
  listedTag?: string | ReadonlyArray<string> | Error,
  options?: {
    readonly currentVersion?: string;
    readonly allowPrerelease?: boolean;
    readonly channel?: string;
    readonly latestTag?: string;
    readonly manifestError?: Error;
  },
) => {
  const allowPrerelease = options?.allowPrerelease ?? true;
  const channel = options?.channel ?? "nightly";
  const currentVersion = options?.currentVersion ?? "0.1.10-nightly.20261112.4580";
  let apiScans = 0;
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    if (path === `${REPO}/releases.atom`) return atomFeed(feedTags);
    if (path === `${REPO}/releases/latest`) {
      if (options?.latestTag === undefined) throw new Error("404");
      return JSON.stringify({ tag_name: options.latestTag });
    }
    if (path === `${REPO}/releases/download/update-feed/${channel}.json`) {
      if (pointerTag === undefined) throw new Error("404");
      return JSON.stringify({ tag_name: pointerTag, name: pointerTag, body: "pointer notes" });
    }
    const manifest = new RegExp(
      `\\/releases\\/download\\/(?:trevize-)?v([^/]+)\\/${channel}\\.yml$`,
    ).exec(path ?? "");
    if (manifest && options?.manifestError) throw options.manifestError;
    if (manifest) return `version: ${manifest[1]}\npath: T3-Code.exe\nsha512: abc\n`;
    apiScans += 1;
    if (listedTag instanceof Error) throw listedTag;
    const listedTags =
      listedTag === undefined ? [] : Array.isArray(listedTag) ? listedTag : [listedTag];
    return JSON.stringify(listedTags.map((tag_name) => ({ tag_name, body: "API notes" })));
  };
  const provider = new GitHubProvider(
    { provider: "github", owner: "pingdotgg", repo: "t3code" },
    // Only the four fields the provider reads; a real AppUpdater needs Electron.
    {
      allowPrerelease,
      channel,
      currentVersion: semver.parse(currentVersion),
      fullChangelog: true,
    } as ProviderArgs[1],
    {
      isUseMultipleRangeRequest: false,
      platform: "win32",
      executor: { request },
    } as ProviderArgs[2],
  );
  const { tag, version, releaseNotes } = await provider.getLatestVersion();
  return { tag, version, releaseNotes, apiScans };
};

// What filled releases.atom on 2026-11-12: ten tags, none of them a nightly.
const crowdedFeed = Array.from({ length: 10 }, (_, i) => `v0.1.10-preview.20261112.${4550 + i}`);

describe("GitHubProvider nightly lookup", () => {
  it.each([
    ["other tags fill the feed", crowdedFeed],
    ["the feed's first nightly is an older one", [nightly(4603)]],
  ])("finds the newest nightly at the fixed pointer when %s", async (_case, feedTags) => {
    expect(await offeredRelease(feedTags, nightly(4606))).toEqual({
      tag: nightly(4606),
      version: nightly(4606).slice(1),
      releaseNotes: "pointer notes",
      apiScans: 0,
    });
  });

  it("still scans the API when the feed has no nightly and the pointer offers nothing new", async () => {
    expect(await offeredRelease(crowdedFeed, nightly(4580), nightly(4606))).toEqual({
      tag: nightly(4606),
      version: nightly(4606).slice(1),
      releaseNotes: "API notes",
      apiScans: 1,
    });
  });

  it.each([
    ["the feed is newer than the pointer", nightly(4603)],
    ["there is no pointer", undefined],
  ])("keeps the feed's nightly when %s", async (_case, pointerTag) => {
    expect(await offeredRelease([nightly(4606)], pointerTag)).toEqual({
      tag: nightly(4606),
      version: nightly(4606).slice(1),
      releaseNotes: [{ version: nightly(4606).slice(1), note: `${nightly(4606)} feed notes` }],
      apiScans: 0,
    });
  });

  it("reports why the nightly manifest failed instead of a missing latest manifest", async () => {
    const timeout = new Error("net::ERR_TIMED_OUT");
    await expect(
      offeredRelease([nightly(4606)], undefined, undefined, { manifestError: timeout }),
    ).rejects.toBe(timeout);
  });
});

const trevizeNightly = (build: number) => `trevize-v0.3.0-nightly.20261215.${build}`;

describe("GitHubProvider trevize-v tag prefix", () => {
  const trevizeNightlyOptions = {
    currentVersion: "0.3.0-nightly.20261215.1",
    allowPrerelease: true,
    channel: "nightly",
  };

  it("finds trevize-v nightlies in the atom feed and parses changelog versions", async () => {
    expect(
      await offeredRelease([trevizeNightly(2)], undefined, undefined, trevizeNightlyOptions),
    ).toEqual({
      tag: trevizeNightly(2),
      version: "0.3.0-nightly.20261215.2",
      releaseNotes: [
        { version: "0.3.0-nightly.20261215.2", note: `${trevizeNightly(2)} feed notes` },
      ],
      apiScans: 0,
    });
  });

  it("prefers a newer trevize-v pointer over an older feed nightly", async () => {
    expect(
      await offeredRelease(
        [trevizeNightly(2)],
        trevizeNightly(3),
        undefined,
        trevizeNightlyOptions,
      ),
    ).toEqual({
      tag: trevizeNightly(3),
      version: "0.3.0-nightly.20261215.3",
      releaseNotes: "pointer notes",
      apiScans: 0,
    });
  });

  it("scans the API for trevize-v nightlies and ignores double-prefixed tags", async () => {
    expect(
      await offeredRelease(
        crowdedFeed,
        trevizeNightly(1),
        ["trevize-vv0.3.0-nightly.20261215.9", trevizeNightly(4)],
        trevizeNightlyOptions,
      ),
    ).toEqual({
      tag: trevizeNightly(4),
      version: "0.3.0-nightly.20261215.4",
      releaseNotes: "API notes",
      apiScans: 1,
    });
  });

  it.each([
    ["trevize-v0.3.0", "0.3.0", "0.2.9"],
    ["v0.1.10", "0.1.10", "0.1.9"],
  ])(
    "resolves stable release %s and builds its changelog",
    async (stableTag, expectedVersion, currentVersion) => {
      expect(
        await offeredRelease([stableTag], undefined, undefined, {
          currentVersion,
          allowPrerelease: false,
          channel: "latest",
          latestTag: stableTag,
        }),
      ).toEqual({
        tag: stableTag,
        version: expectedVersion,
        releaseNotes: [{ version: expectedVersion, note: `${stableTag} feed notes` }],
        apiScans: 0,
      });
    },
  );
});
