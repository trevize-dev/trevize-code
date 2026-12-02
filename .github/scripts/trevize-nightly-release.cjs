const MINIMUM_RELEASE_GAP_MS = 6 * 60 * 60 * 1000;
const TREVIZE_TAG_PREFIX = "trevize-v";
const BASE_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;
const STABLE_TAG_PATTERN = /^trevize-v(\d+)\.(\d+)\.(\d+)$/;
const NIGHTLY_TAG_PATTERN = /^trevize-v(\d+\.\d+\.\d+)-nightly\.(\d{8})\.(\d+)$/;

const RELEASES_QUERY = `
  query ($owner: String!, $repo: String!, $cursor: String) {
    repository(owner: $owner, name: $repo) {
      releases(first: 100, after: $cursor, orderBy: { field: CREATED_AT, direction: DESC }) {
        pageInfo { hasNextPage endCursor }
        nodes {
          tagName
          isDraft
          publishedAt
          releaseAssets(first: 20) {
            nodes { name }
          }
        }
      }
    }
  }
`;

function parseBaseVersion(version) {
  const match = BASE_VERSION_PATTERN.exec(version);
  if (!match) {
    throw new Error(`Invalid base version "${version}". Expected X.Y.Z.`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareBaseVersions(left, right) {
  const a = parseBaseVersion(left);
  const b = parseBaseVersion(right);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function bumpPatchVersion(version) {
  const [major, minor, patch] = parseBaseVersion(version);
  return `${major}.${minor}.${patch + 1}`;
}

function formatUtcDateStamp(now = Date.now()) {
  const date = new Date(now);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function isStableTrevizeTag(tag) {
  return typeof tag === "string" && STABLE_TAG_PATTERN.test(tag);
}

function isNightlyTrevizeTag(tag) {
  return typeof tag === "string" && NIGHTLY_TAG_PATTERN.test(tag);
}

function hasDesktopNightlyManifest(release) {
  const assets = release.releaseAssets?.nodes;
  if (!Array.isArray(assets)) return true;
  return assets.some(
    (asset) => typeof asset?.name === "string" && /^nightly(?:-[a-z0-9-]+)?\.yml$/.test(asset.name),
  );
}

function findLatestPublishedNightly(releases, { requireDesktopManifest = false } = {}) {
  let latest;
  for (const release of releases) {
    if (release.isDraft || !release.publishedAt || !isNightlyTrevizeTag(release.tagName)) continue;
    if (requireDesktopManifest && !hasDesktopNightlyManifest(release)) continue;
    if (!latest || Date.parse(release.publishedAt) > Date.parse(latest.publishedAt)) {
      latest = release;
    }
  }
  return latest;
}

function findHighestStableRelease(releases) {
  let highest;
  for (const release of releases) {
    if (release.isDraft || !release.publishedAt || !isStableTrevizeTag(release.tagName)) continue;
    const version = release.tagName.slice(TREVIZE_TAG_PREFIX.length);
    if (!highest || compareBaseVersions(version, highest.version) > 0) {
      highest = { ...release, version };
    }
  }
  return highest;
}

/**
 * Derive the next Trevize nightly version from published `trevize-vX.Y.Z` releases rather than
 * `apps/desktop/package.json`, which carries upstream's lower 0.1.x version line.
 */
function resolveNextNightlyRelease({
  releases,
  runNumber,
  commitSha,
  baseVersionOverride = "",
  now = Date.now(),
}) {
  const numericRun = Number(runNumber);
  if (!Number.isInteger(numericRun) || numericRun <= 0) {
    throw new Error(`Invalid GitHub run number "${runNumber}".`);
  }
  const shortSha = String(commitSha || "")
    .trim()
    .slice(0, 7);
  if (shortSha.length < 7) {
    throw new Error(`Invalid commit SHA "${commitSha}".`);
  }

  const highestStable = findHighestStableRelease(releases);
  const lastNightly = findLatestPublishedNightly(releases);

  const trimmedOverride = String(baseVersionOverride || "").trim();
  const nextBaseVersion = trimmedOverride
    ? (parseBaseVersion(trimmedOverride), trimmedOverride)
    : highestStable
      ? bumpPatchVersion(highestStable.version)
      : "0.0.1";

  if (highestStable && compareBaseVersions(nextBaseVersion, highestStable.version) <= 0) {
    throw new Error(
      `Nightly base version ${nextBaseVersion} must be greater than the latest stable Trevize release ${highestStable.version}.`,
    );
  }

  const version = `${nextBaseVersion}-nightly.${formatUtcDateStamp(now)}.${numericRun}`;
  const tag = `${TREVIZE_TAG_PREFIX}${version}`;
  const releaseName = `Trevize Nightly ${version} (${shortSha})`;
  const previousTag = lastNightly?.tagName ?? highestStable?.tagName ?? "";

  return {
    version,
    tag,
    releaseName,
    previousTag,
    lastNightly,
    highestStable,
  };
}

function repositoryDefaultBranch(context) {
  const branch = context.payload.repository?.default_branch;
  if (!branch) {
    throw new Error("GitHub did not provide the repository default branch.");
  }
  return branch;
}

async function assertDefaultBranchRelease({ github, context }) {
  const defaultBranch = repositoryDefaultBranch(context);
  if (context.eventName === "workflow_dispatch" && context.ref !== `refs/heads/${defaultBranch}`) {
    throw new Error(
      `Nightly releases must be dispatched from ${defaultBranch}; selected ${context.ref}.`,
    );
  }
  const { data: comparison } = await github.rest.repos.compareCommitsWithBasehead({
    ...context.repo,
    basehead: `${context.sha}...${defaultBranch}`,
    per_page: 1,
  });
  if (comparison.status !== "ahead" && comparison.status !== "identical") {
    throw new Error(
      `Release commit ${context.sha} is not contained in ${defaultBranch} (${comparison.status}).`,
    );
  }
}

async function listPublishedTrevizeReleases({ github, context }) {
  const releases = [];
  let cursor = null;
  do {
    const { repository } = await github.graphql(RELEASES_QUERY, { ...context.repo, cursor });
    const { nodes, pageInfo } = repository.releases;
    for (const release of nodes) {
      if (release.isDraft || !release.publishedAt) continue;
      if (isStableTrevizeTag(release.tagName) || isNightlyTrevizeTag(release.tagName)) {
        releases.push(release);
      }
    }
    cursor = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (cursor);
  return releases;
}

async function shouldReleaseNightly({ github, context, core, releases, now = Date.now() }) {
  const lastNightly = findLatestPublishedNightly(releases);
  if (!lastNightly) {
    core.info("No published Trevize nightly found. Proceeding with release.");
    return true;
  }

  const tag = lastNightly.tagName;
  if (now - Date.parse(lastNightly.publishedAt) < MINIMUM_RELEASE_GAP_MS) {
    core.info(`Nightly ${tag} was published less than six hours ago. Skipping.`);
    return false;
  }

  const { data: comparison } = await github.rest.repos.compareCommitsWithBasehead({
    ...context.repo,
    basehead: `${tag}...${context.sha}`,
    per_page: 1,
  });
  if (comparison.status !== "ahead") {
    core.info(`Candidate commit is ${comparison.status} relative to ${tag}. Skipping.`);
    return false;
  }

  core.info(`New commits since ${tag}, and the six-hour gap has passed.`);
  return true;
}

async function readNightlyUpdateFeed({
  github,
  context,
  fetch = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const releases = await listPublishedTrevizeReleases({ github, context });
  const latest = findLatestPublishedNightly(releases, { requireDesktopManifest: true });
  if (!latest) return {};

  const base = `https://github.com/${context.repo.owner}/${context.repo.repo}`;
  const signal = () => AbortSignal.timeout(30_000);
  const pointer = await fetch(`${base}/releases/download/update-feed/nightly.json`, {
    signal: signal(),
  });
  if (!pointer.ok && pointer.status !== 404) {
    throw new Error(`The update-feed pointer answered HTTP ${pointer.status}.`);
  }
  let pointerTag;
  if (pointer.ok) {
    const body = await pointer.text();
    try {
      pointerTag = JSON.parse(body)?.tag_name;
    } catch {}
  }

  const readFeed = async () => {
    try {
      const feed = await fetch(`${base}/releases.atom`, { signal: signal() });
      const body = feed.ok ? await feed.text() : "";
      if (!/<feed[\s>]/.test(body)) return {};
      const feedTags = Array.from(body.matchAll(/href="[^"]*\/releases\/tag\/([^"]+)"/g), (match) =>
        decodeURIComponent(match[1]),
      );
      const feedNightly = feedTags.find((tag) => isNightlyTrevizeTag(tag));
      return { feedTags, feedNightly };
    } catch {
      return {};
    }
  };

  let feed = await readFeed();
  for (let retry = 0; retry < 3 && feed.feedTags && feed.feedNightly !== latest.tagName; retry++) {
    await sleep(30_000);
    feed = await readFeed();
  }

  return { tag: latest.tagName, pointerTag, ...feed };
}

module.exports = {
  MINIMUM_RELEASE_GAP_MS,
  TREVIZE_TAG_PREFIX,
  STABLE_TAG_PATTERN,
  NIGHTLY_TAG_PATTERN,
  bumpPatchVersion,
  compareBaseVersions,
  formatUtcDateStamp,
  isStableTrevizeTag,
  isNightlyTrevizeTag,
  findLatestPublishedNightly,
  findHighestStableRelease,
  resolveNextNightlyRelease,
  assertDefaultBranchRelease,
  listPublishedTrevizeReleases,
  shouldReleaseNightly,
  readNightlyUpdateFeed,
};
