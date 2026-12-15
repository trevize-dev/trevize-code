import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import type { TrevizeApi } from "@t3tools/client-runtime/trevize";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  buildManagedSandboxContext,
  filterOutManagedSandboxes,
  filterUserManagedMachines,
  isManagedSandboxEnvironment,
  type ManagedSandboxCandidate,
} from "./managedSandboxes";

function makeTrevizeEnv(id: string, httpBaseUrl: string): TrevizeApi.TrevizeEnvironment {
  return {
    id,
    workspaceId: "ws_acme",
    title: id,
    status: "running",
    repositoryIds: [],
    httpBaseUrl,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

function makePrimaryCandidate(id: string): ManagedSandboxCandidate {
  const environmentId = EnvironmentId.make(id);
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "This computer",
    httpBaseUrl: "http://127.0.0.1:3773",
    wsBaseUrl: "ws://127.0.0.1:3773",
  });
  const entry: ConnectionCatalogEntry = {
    target,
    profile: Option.none(),
    enabled: true,
    pinned: true,
  };
  return { environmentId, entry };
}

function makeBearerCandidate(input: {
  readonly id: string;
  readonly connectionId: string;
  readonly label: string;
  readonly httpBaseUrl: string;
}): ManagedSandboxCandidate {
  const environmentId = EnvironmentId.make(input.id);
  const target = new BearerConnectionTarget({
    environmentId,
    label: input.label,
    connectionId: input.connectionId,
  });
  const profile = new BearerConnectionProfile({
    connectionId: input.connectionId,
    environmentId,
    label: input.label,
    httpBaseUrl: input.httpBaseUrl,
    wsBaseUrl: input.httpBaseUrl.replace(/^http/, "ws"),
  });
  const entry: ConnectionCatalogEntry = {
    target,
    profile: Option.some(profile),
    enabled: true,
  };
  return { environmentId, entry };
}

describe("managedSandboxes", () => {
  it("excludes Trevize Cloud managed sandboxes from machine settings and bulk operations while preserving user-managed machines", () => {
    const local = makePrimaryCandidate("local");
    const sshHost = makeBearerCandidate({
      id: "remote-ssh",
      connectionId: "ssh:devbox",
      label: "Devbox",
      httpBaseUrl: "https://devbox.example.com",
    });
    const trevizeCloud = makeBearerCandidate({
      id: "trevize-cloud",
      connectionId: "trevize:cloud",
      label: "Trevize Cloud",
      httpBaseUrl: "https://cloud.trevize.dev",
    });
    const managedSandbox = makeBearerCandidate({
      id: "sbx-managed",
      connectionId: "trevize:env:1",
      label: "Managed sandbox",
      httpBaseUrl: "https://sbx-1.sandboxes.trevize.dev",
    });
    const sessionSandbox = makeBearerCandidate({
      id: "sbx-session",
      connectionId: "trevize:session:1",
      label: "Session sandbox",
      httpBaseUrl: "https://sbx-2.sandboxes.trevize.dev",
    });
    const originSandbox = makeBearerCandidate({
      id: "sbx-origin",
      connectionId: "relay:sbx-3",
      label: "Origin-matched sandbox",
      httpBaseUrl: "https://managed.trevize.dev/sandbox/3",
    });

    const context = buildManagedSandboxContext(
      {
        managedEnvironments: new Map([
          [
            EnvironmentId.make("sbx-managed"),
            makeTrevizeEnv("sbx-managed", "https://sbx-1.sandboxes.trevize.dev"),
          ],
        ]),
        sessionEnvironments: new Map([
          [
            EnvironmentId.make("sbx-session"),
            makeTrevizeEnv("sbx-session", "https://sbx-2.sandboxes.trevize.dev"),
          ],
        ]),
      },
      {
        managedOrigins: ["https://managed.trevize.dev"],
      },
    );

    expect(isManagedSandboxEnvironment(local, context)).toBe(false);
    expect(isManagedSandboxEnvironment(sshHost, context)).toBe(false);
    expect(isManagedSandboxEnvironment(trevizeCloud, context)).toBe(false);
    expect(isManagedSandboxEnvironment(managedSandbox, context)).toBe(true);
    expect(isManagedSandboxEnvironment(sessionSandbox, context)).toBe(true);
    expect(isManagedSandboxEnvironment(originSandbox, context)).toBe(true);

    const all = [local, sshHost, trevizeCloud, managedSandbox, sessionSandbox, originSandbox];

    expect(filterOutManagedSandboxes(all, context).map((env) => env.environmentId)).toEqual([
      EnvironmentId.make("local"),
      EnvironmentId.make("remote-ssh"),
      EnvironmentId.make("trevize-cloud"),
    ]);

    expect(filterUserManagedMachines(all, context).map((env) => env.environmentId)).toEqual([
      EnvironmentId.make("local"),
      EnvironmentId.make("remote-ssh"),
    ]);
  });
});
