// oxlint-disable effecttsgo/node-builtin-import -- Node unit test exercising the plain-Node artifact scanner.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { scanPublicArtifacts } from "../../scripts/verify-public-artifacts";

function withTempDist(files: Readonly<Record<string, string>>, run: (dir: string) => void): void {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "trevize-public-artifacts-"));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = NodePath.join(dir, relativePath);
      NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
      NodeFS.writeFileSync(fullPath, content, "utf8");
    }
    run(dir);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

describe("scanPublicArtifacts", () => {
  it("passes on clean public web bundles and source maps", () => {
    withTempDist(
      {
        "index.html": "<html><script src='/assets/index.js'></script></html>",
        "assets/index.js":
          "import '@t3tools/contracts'; export const appExtension = {}; console.log('trevize-code');",
        "assets/index.js.map": JSON.stringify({
          version: 3,
          sources: [
            "../src/appExtension/defaultExtension.ts",
            "../src/trevize/Spaces.tsx",
            "../../packages/contracts/src/index.ts",
            "node_modules/@t3tools/client-runtime/src/index.ts",
          ],
        }),
      },
      (dir) => {
        expect(scanPublicArtifacts(dir)).toEqual([]);
      },
    );
  });

  it("flags private package references under any scope in chunks and source maps", () => {
    withTempDist(
      {
        "assets/chunk-a.js": 'import "@trevize/trevize-ui"; const x = "@acme/trevize-client";',
        "assets/chunk-b.js.map": JSON.stringify({
          version: 3,
          sources: ["../../../packages/trevize-contracts/src/index.ts"],
        }),
      },
      (dir) => {
        const findings = scanPublicArtifacts(dir);
        expect(findings.map((finding) => [finding.file, finding.label])).toEqual([
          ["assets/chunk-a.js", "private @trevize/ package specifier"],
          ["assets/chunk-a.js", "private package trevize-ui"],
          ["assets/chunk-a.js", "private package trevize-client"],
          ["assets/chunk-b.js.map", "private package trevize-contracts"],
        ]);
      },
    );
  });

  it("rejects any @trevize/ package specifier in bundles and source maps", () => {
    withTempDist(
      {
        "assets/chunk-contracts.js": 'import { foo } from "@trevize/contracts";',
        "assets/chunk-server.js": 'const pkg = "@trevize/cloud-server/rpc";',
        "assets/chunk-ui.js.map": JSON.stringify({
          version: 3,
          sources: ["../../../node_modules/@trevize/ui/dist/index.js"],
        }),
        "assets/chunk-client.js.map": JSON.stringify({
          version: 3,
          sources: ["../../../node_modules/@trevize/client/src/index.ts"],
        }),
      },
      (dir) => {
        const findings = scanPublicArtifacts(dir);
        expect(findings.map((finding) => [finding.file, finding.label, finding.match])).toEqual([
          ["assets/chunk-client.js.map", "private @trevize/ package specifier", "/@trevize/client"],
          [
            "assets/chunk-contracts.js",
            "private @trevize/ package specifier",
            '"@trevize/contracts',
          ],
          [
            "assets/chunk-server.js",
            "private @trevize/ package specifier",
            '"@trevize/cloud-server',
          ],
          ["assets/chunk-ui.js.map", "private @trevize/ package specifier", "/@trevize/ui"],
        ]);
      },
    );
  });

  it("flags leaked test fixtures and explicit private extension module paths", () => {
    withTempDist(
      {
        "assets/index.js": "const marker = 'testAppExtension';",
        "assets/ext.js.map": JSON.stringify({
          version: 3,
          sources: ["../../commercial/privateAppExtension.tsx"],
        }),
      },
      (dir) => {
        const findings = scanPublicArtifacts(dir, {
          forbiddenPaths: ["commercial/privateAppExtension.tsx"],
        });
        expect(findings.map((finding) => [finding.file, finding.label])).toEqual([
          [
            "assets/ext.js.map",
            'private extension module path "commercial/privateAppExtension.tsx"',
          ],
          ["assets/index.js", "test app extension fixture"],
        ]);
      },
    );
  });
});
