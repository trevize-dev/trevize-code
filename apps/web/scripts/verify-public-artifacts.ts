// oxlint-disable effecttsgo/node-builtin-import -- plain Node script CI runs against the built client.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const SCANNABLE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".json",
  ".map",
  ".webmanifest",
]);

interface ForbiddenPattern {
  readonly label: string;
  readonly regex: RegExp;
}

const BASE_FORBIDDEN_PATTERNS: ReadonlyArray<ForbiddenPattern> = [
  {
    label: "private @trevize/ package specifier",
    regex: /(?:^|[^a-z0-9._-])@trevize\/[a-z0-9._-]+/gi,
  },
  {
    label: "private package trevize-ui",
    regex: /(?:^|[^a-z0-9_-])(?:@[a-z0-9._-]+\/)?trevize-ui(?=$|[^a-z0-9_-])/gi,
  },
  {
    label: "private package trevize-client",
    regex: /(?:^|[^a-z0-9_-])(?:@[a-z0-9._-]+\/)?trevize-client(?=$|[^a-z0-9_-])/gi,
  },
  {
    label: "private package trevize-contracts",
    regex: /(?:^|[^a-z0-9_-])(?:@[a-z0-9._-]+\/)?trevize-contracts(?=$|[^a-z0-9_-])/gi,
  },
  {
    label: "test app extension fixture",
    regex: /(?:^|[^a-z0-9_-])testAppExtension(?=$|[^a-z0-9_-])/g,
  },
];

export interface PublicArtifactFinding {
  readonly file: string;
  readonly label: string;
  readonly match: string;
}

export interface ScanPublicArtifactsOptions {
  readonly forbiddenPaths?: ReadonlyArray<string>;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectFiles(rootDir: string): string[] {
  const results: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && SCANNABLE_EXTENSIONS.has(NodePath.extname(entry.name))) {
        results.push(fullPath);
      }
    }
  }
  results.sort();
  return results;
}

function buildPatterns(options: ScanPublicArtifactsOptions): ReadonlyArray<ForbiddenPattern> {
  const extra: ForbiddenPattern[] = [];
  for (const rawPath of options.forbiddenPaths ?? []) {
    const normalized = rawPath.trim().replaceAll("\\", "/");
    if (normalized.length === 0) continue;
    extra.push({
      label: `private extension module path "${normalized}"`,
      regex: new RegExp(escapeRegExp(normalized), "g"),
    });
  }
  return [...BASE_FORBIDDEN_PATTERNS, ...extra];
}

/**
 * Scans built web bundles and source maps in `distDir` for references to private packages
 * or non-public extension module paths.
 */
export function scanPublicArtifacts(
  distDir: string,
  options: ScanPublicArtifactsOptions = {},
): PublicArtifactFinding[] {
  if (!NodeFS.statSync(distDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Public web build directory does not exist: "${distDir}".`);
  }

  const patterns = buildPatterns(options);
  const findings: PublicArtifactFinding[] = [];

  for (const filePath of collectFiles(distDir)) {
    const content = NodeFS.readFileSync(filePath, "utf8");
    const relativeFile = NodePath.relative(distDir, filePath).replaceAll("\\", "/");
    for (const pattern of patterns) {
      pattern.regex.lastIndex = 0;
      const match = pattern.regex.exec(content);
      if (match !== null) {
        findings.push({
          file: relativeFile,
          label: pattern.label,
          match: match[0].trim(),
        });
      }
    }
  }

  return findings;
}

function parseCliArgs(argv: ReadonlyArray<string>): {
  readonly distDir: string;
  readonly forbiddenPaths: string[];
} {
  const defaultDistDir = NodeURL.fileURLToPath(new URL("../dist", import.meta.url));
  let distDir = defaultDistDir;
  const forbiddenPaths: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dir") {
      const value = argv[index + 1];
      if (!value) throw new Error("Missing value for --dir.");
      distDir = NodePath.resolve(value);
      index += 1;
      continue;
    }
    if (arg === "--forbidden-path") {
      const value = argv[index + 1];
      if (!value) throw new Error("Missing value for --forbidden-path.");
      forbiddenPaths.push(value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return { distDir, forbiddenPaths };
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return NodePath.resolve(entry) === NodeURL.fileURLToPath(import.meta.url);
}

if (isDirectExecution()) {
  const configuredExtension = process.env.TREVIZE_APP_EXTENSION?.trim() ?? "";
  if (configuredExtension.length > 0) {
    console.error(
      `Public artifact check failed: TREVIZE_APP_EXTENSION is set to "${configuredExtension}". Public builds must not configure a private extension override.`,
    );
    process.exit(1);
  }

  const { distDir, forbiddenPaths } = parseCliArgs(process.argv.slice(2));
  const findings = scanPublicArtifacts(distDir, { forbiddenPaths });
  if (findings.length > 0) {
    console.error(`Public artifact check failed in ${distDir}:`);
    for (const finding of findings) {
      console.error(`  - ${finding.file}: matched ${finding.label} (${finding.match})`);
    }
    process.exit(1);
  }

  console.log(`Public web artifacts verified clean in ${distDir}.`);
}
