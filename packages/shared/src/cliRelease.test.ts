import { describe, expect, it } from "vite-plus/test";

import {
  cliArchiveFileName,
  cliArchiveTarCommand,
  newestCliReleaseVersion,
  parseChecksums,
  resolveCliArchiveCandidatesFromChecksums,
} from "./cliRelease.ts";

describe("cliRelease", () => {
  it("parses sha256sum output including binary-mode markers", () => {
    const checksums = parseChecksums(
      [
        `${"a".repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${"B".repeat(64)} *t3-1.2.3-win32-x64.zip`,
        "not a checksum line",
        "",
      ].join("\n"),
    );
    expect(checksums.get("t3-1.2.3-linux-x64.tar.gz")).toBe("a".repeat(64));
    expect(checksums.get("t3-1.2.3-win32-x64.zip")).toBe("b".repeat(64));
    expect(checksums.size).toBe(2);
  });

  it("extracts with the System32 bsdtar on Windows and plain tar elsewhere", () => {
    expect(cliArchiveTarCommand("linux", {})).toBe("tar");
    expect(cliArchiveTarCommand("win32", { SystemRoot: "D:\\Win" })).toBe(
      "D:\\Win\\System32\\tar.exe",
    );
    expect(cliArchiveTarCommand("win32", {})).toBe("C:\\Windows\\System32\\tar.exe");
  });

  it("picks the newest non-draft release on the requested channel", () => {
    const releases = [
      { tag_name: "trevize-v1.2.4-preview.20260912.9", draft: true },
      { tag_name: "trevize-v1.2.4-preview.20260912.8" },
      { tag_name: "trevize-v1.2.4-nightly.20260912.7" },
      { tag_name: "desktop-preview" },
      { tag_name: "trevize-v1.2.3" },
      { tag_name: "trevize-v1.2.3-nightly.20260911.2" },
    ];
    expect(newestCliReleaseVersion(releases, "preview")).toBe("1.2.4-preview.20260912.8");
    expect(newestCliReleaseVersion(releases, "preview", { includeDrafts: true })).toBe(
      "1.2.4-preview.20260912.9",
    );
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("1.2.4-nightly.20260912.7");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("1.2.3");
    expect(newestCliReleaseVersion([{ tag_name: "trevize-v1.2.3" }], "preview")).toBeUndefined();
  });

  it("formats trevize- archive names by default and supports legacy t3- prefix", () => {
    expect(cliArchiveFileName("1.2.3", "linux-x64")).toBe("trevize-1.2.3-linux-x64.tar.gz");
    expect(cliArchiveFileName("1.2.3", "win32-x64")).toBe("trevize-1.2.3-win32-x64.zip");
    expect(cliArchiveFileName("1.2.3", "darwin-arm64", "t3")).toBe("t3-1.2.3-darwin-arm64.tar.gz");
    expect(cliArchiveFileName("1.2.3", "win32-arm64", "t3")).toBe("t3-1.2.3-win32-arm64.zip");
  });

  it("prefers trevize- archives in SHA256SUMS and falls back to legacy t3-", () => {
    const trevizeHex = "a".repeat(64);
    const legacyHex = "b".repeat(64);
    const dual = parseChecksums(
      [
        `${legacyHex}  t3-1.2.3-linux-x64.tar.gz`,
        `${trevizeHex}  trevize-1.2.3-linux-x64.tar.gz`,
      ].join("\n"),
    );
    expect(resolveCliArchiveCandidatesFromChecksums(dual, "1.2.3", "linux-x64")).toEqual([
      { fileName: "trevize-1.2.3-linux-x64.tar.gz", expected: trevizeHex },
      { fileName: "t3-1.2.3-linux-x64.tar.gz", expected: legacyHex },
    ]);

    const legacyOnly = parseChecksums(`${legacyHex}  t3-1.2.3-linux-x64.tar.gz\n`);
    expect(resolveCliArchiveCandidatesFromChecksums(legacyOnly, "1.2.3", "linux-x64")).toEqual([
      { fileName: "t3-1.2.3-linux-x64.tar.gz", expected: legacyHex },
    ]);

    const trevizeOnly = parseChecksums(`${trevizeHex}  trevize-1.2.3-win32-x64.zip\n`);
    expect(resolveCliArchiveCandidatesFromChecksums(trevizeOnly, "1.2.3", "win32-x64")).toEqual([
      { fileName: "trevize-1.2.3-win32-x64.zip", expected: trevizeHex },
    ]);

    const onlyLegacyUploaded = new Map([["t3-1.2.3-linux-x64.tar.gz", "https://api.example/1"]]);
    expect(
      resolveCliArchiveCandidatesFromChecksums(dual, "1.2.3", "linux-x64", onlyLegacyUploaded),
    ).toEqual([{ fileName: "t3-1.2.3-linux-x64.tar.gz", expected: legacyHex }]);

    expect(resolveCliArchiveCandidatesFromChecksums(dual, "1.2.3", "darwin-arm64")).toEqual([]);
  });
});
