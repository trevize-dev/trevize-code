import { EnvironmentId } from "@t3tools/contracts";
import type * as TrevizeApi from "./api.ts";
import type * as TrevizeSync from "./sync.ts";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveTrevizeAutoWakeMode,
  resolveTrevizeEnvironmentNotice,
  resolveTrevizeSendWake,
  trevizeStartStepOf,
} from "./startProgress.ts";

describe("resolveTrevizeEnvironmentNotice", () => {
  const progress = (
    status: "provisioning" | "starting" | "stopped" | "failed",
    phase: string | null = null,
    recovering = false,
    error: string | null = null,
  ) => ({ status, phase, recovering, error });

  it.each([
    ["sandbox", "sandbox", 1],
    ["replacing-sandbox", "sandbox", 1],
    ["runtime-env", "network", 2],
    ["space", "repositories", 3],
    ["runtime", "runtime", 4],
    ["a-phase-from-a-newer-server", "sandbox", 1],
  ] as const)("shows phase %s as step %s (%i)", (phase, step, stepNumber) => {
    expect(trevizeStartStepOf(phase)).toBe(step);
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: progress("starting", phase),
        waking: false,
        sleeping: false,
      }),
    ).toMatchObject({ kind: "starting", step, stepNumber });
  });

  it("carries a recovery through every step and flags the sandbox replacement", () => {
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: progress("starting", "replacing-sandbox", true),
        waking: false,
        sleeping: false,
      }),
    ).toMatchObject({
      kind: "starting",
      recovering: true,
      replacingSandbox: true,
    });
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: progress("starting", "repositories", true),
        waking: true,
        sleeping: false,
      }),
    ).toMatchObject({
      step: "repositories",
      recovering: true,
      replacingSandbox: false,
    });
  });

  it("treats this device's wake as starting before Trevize reports it, even after a failure", () => {
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: progress("failed", null, false, "boom"),
        waking: true,
        sleeping: false,
      }),
    ).toMatchObject({ kind: "starting", step: "sandbox" });
  });

  it("reports a failed start with its error, and a stopped environment as asleep", () => {
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: progress("failed", null, false, "boom"),
        waking: false,
        sleeping: false,
      }),
    ).toEqual({ kind: "failed", error: "boom" });
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: undefined,
        waking: false,
        sleeping: true,
      }),
    ).toEqual({ kind: "asleep" });
  });

  it("leaves running and non-Trevize environments to the connection banner", () => {
    expect(
      resolveTrevizeEnvironmentNotice({
        progress: undefined,
        waking: false,
        sleeping: false,
      }),
    ).toBeNull();
  });
});

describe("resolveTrevizeAutoWakeMode", () => {
  const ENV_A = EnvironmentId.make("t3-env-a");
  const trevizeEnv: TrevizeApi.TrevizeEnvironment = {
    id: "env_a",
    workspaceId: "ws_1",
    title: "Sandbox",
    status: "running",
    repositoryIds: [],
    httpBaseUrl: "https://env-env_a.gw.example.test",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  type AutoWakeSync = Pick<
    TrevizeSync.TrevizeCloudSyncState,
    "sleeping" | "waking" | "progress" | "managedEnvironments"
  >;
  const baseSync = (overrides: Partial<AutoWakeSync> = {}): AutoWakeSync => ({
    sleeping: new Map(),
    waking: new Set(),
    progress: new Map(),
    managedEnvironments: new Map([[ENV_A, trevizeEnv]]),
    ...overrides,
  });

  it("wakes immediately when Trevize already reported the environment sleeping", () => {
    const sync = baseSync({
      sleeping: new Map([[ENV_A, { ...trevizeEnv, status: "stopped" }]]),
    });
    expect(
      resolveTrevizeAutoWakeMode({
        environmentId: ENV_A,
        connectionPhase: "connecting",
        sync,
      }),
    ).toBe("sleeping");
  });

  it("probes wake immediately when a managed Trevize environment drops to reconnecting before sync sees it stopped", () => {
    expect(
      resolveTrevizeAutoWakeMode({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: baseSync(),
      }),
    ).toBe("reconnecting");
  });

  it("does not probe wake during initial connecting, offline, failed, in-flight start, approval, or non-Trevize environments", () => {
    const sync = baseSync();
    expect(
      resolveTrevizeAutoWakeMode({ environmentId: ENV_A, connectionPhase: "connecting", sync }),
    ).toBeNull();
    expect(
      resolveTrevizeAutoWakeMode({ environmentId: ENV_A, connectionPhase: "connected", sync }),
    ).toBeNull();
    expect(
      resolveTrevizeAutoWakeMode({ environmentId: ENV_A, connectionPhase: "offline", sync }),
    ).toBeNull();
    expect(
      resolveTrevizeAutoWakeMode({ environmentId: ENV_A, connectionPhase: "error", sync }),
    ).toBeNull();
    expect(
      resolveTrevizeAutoWakeMode({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        awaitingApproval: true,
        sync,
      }),
    ).toBeNull();
    expect(
      resolveTrevizeAutoWakeMode({
        environmentId: EnvironmentId.make("local-env"),
        connectionPhase: "reconnecting",
        sync,
      }),
    ).toBeNull();

    const failedSync = baseSync({
      progress: new Map([
        [ENV_A, { status: "failed", phase: null, recovering: false, error: "boom" }],
      ]),
    });
    expect(
      resolveTrevizeAutoWakeMode({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: failedSync,
      }),
    ).toBeNull();

    const startingSync = baseSync({
      progress: new Map([
        [ENV_A, { status: "starting", phase: "network", recovering: false, error: null }],
      ]),
    });
    expect(
      resolveTrevizeAutoWakeMode({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: startingSync,
      }),
    ).toBeNull();
  });
});

describe("resolveTrevizeSendWake", () => {
  const ENV_A = EnvironmentId.make("t3-env-a");
  const trevizeEnv: TrevizeApi.TrevizeEnvironment = {
    id: "env_a",
    workspaceId: "ws_1",
    title: "Sandbox",
    status: "running",
    repositoryIds: [],
    httpBaseUrl: "https://env-env_a.gw.example.test",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  type SendWakeSync = Pick<
    TrevizeSync.TrevizeCloudSyncState,
    "sleeping" | "waking" | "progress" | "managedEnvironments"
  >;
  const baseSync = (overrides: Partial<SendWakeSync> = {}): SendWakeSync => ({
    sleeping: new Map(),
    waking: new Set(),
    progress: new Map(),
    managedEnvironments: new Map([[ENV_A, trevizeEnv]]),
    ...overrides,
  });

  it("wakes a sleeping environment, or a managed one that dropped before sync saw it stop", () => {
    const sleeping = baseSync({
      sleeping: new Map([[ENV_A, { ...trevizeEnv, status: "stopped" }]]),
    });
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "connecting",
        sync: sleeping,
      }),
    ).toBe("wake");
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: baseSync(),
      }),
    ).toBe("wake");
  });

  it("waits for a start already in flight instead of waking again", () => {
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: baseSync({ waking: new Set([ENV_A]) }),
      }),
    ).toBe("wait");
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: baseSync({
          progress: new Map([
            [ENV_A, { status: "starting", phase: "network", recovering: false, error: null }],
          ]),
        }),
      }),
    ).toBe("wait");
  });

  it("leaves connected, offline, failed, awaiting-approval and non-Trevize environments alone", () => {
    const sleeping = baseSync({
      sleeping: new Map([[ENV_A, { ...trevizeEnv, status: "stopped" }]]),
    });
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "connected",
        sync: sleeping,
      }),
    ).toBeNull();
    expect(
      resolveTrevizeSendWake({ environmentId: ENV_A, connectionPhase: "offline", sync: sleeping }),
    ).toBeNull();
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        awaitingApproval: true,
        sync: sleeping,
      }),
    ).toBeNull();
    expect(
      resolveTrevizeSendWake({
        environmentId: ENV_A,
        connectionPhase: "reconnecting",
        sync: baseSync({
          progress: new Map([
            [ENV_A, { status: "failed", phase: null, recovering: false, error: "boom" }],
          ]),
        }),
      }),
    ).toBeNull();
    expect(
      resolveTrevizeSendWake({
        environmentId: EnvironmentId.make("local-env"),
        connectionPhase: "reconnecting",
        sync: baseSync(),
      }),
    ).toBeNull();
  });
});
