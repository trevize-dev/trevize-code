import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import {
  isTrevizeStartInFlight,
  type TrevizeCloudSyncState,
  type TrevizeStartProgress,
} from "./sync.ts";
import type { EnvironmentId } from "@t3tools/contracts";

/**
 * The steps a Trevize environment start shows, in order. Trevize reports
 * finer phases (`TrevizeEnvironmentStart.phase`); several map to one step.
 */
export const TREVIZE_START_STEPS = ["sandbox", "network", "repositories", "runtime"] as const;
export type TrevizeStartStep = (typeof TREVIZE_START_STEPS)[number];

/** The step a Trevize start phase belongs to; unknown phases count as the first. */
export function trevizeStartStepOf(phase: string | null): TrevizeStartStep {
  switch (phase) {
    case "network":
    case "runtime-env":
      return "network";
    case "repositories":
    case "space":
      return "repositories";
    case "runtime":
      return "runtime";
    default:
      return "sandbox";
  }
}

/** What the composer says about a Trevize environment that is not connected. */
export type TrevizeEnvironmentNotice =
  | { readonly kind: "asleep" }
  | {
      readonly kind: "starting";
      readonly step: TrevizeStartStep;
      /** 1-based position of `step` in {@link TREVIZE_START_STEPS}. */
      readonly stepNumber: number;
      /** Trevize replaced a sandbox that broke on the provider. */
      readonly recovering: boolean;
      /** The new sandbox is being created (`replacing-sandbox`). */
      readonly replacingSandbox: boolean;
    }
  | { readonly kind: "failed"; readonly error: string | null };

function starting(phase: string | null, recovering: boolean): TrevizeEnvironmentNotice {
  const step = trevizeStartStepOf(phase);
  return {
    kind: "starting",
    step,
    stepNumber: TREVIZE_START_STEPS.indexOf(step) + 1,
    recovering,
    replacingSandbox: phase === "replacing-sandbox",
  };
}

/**
 * The notice for a saved Trevize environment, or null when Trevize has
 * nothing to add (it runs, or this is not a Trevize environment): then the
 * plain connection banner applies. A wake from this device counts as
 * starting even before Trevize reports the start.
 */
export function resolveTrevizeEnvironmentNotice(input: {
  readonly progress: TrevizeStartProgress | undefined;
  readonly waking: boolean;
  readonly sleeping: boolean;
}): TrevizeEnvironmentNotice | null {
  const { progress } = input;
  if (progress !== undefined && isTrevizeStartInFlight(progress)) {
    return starting(progress.phase, progress.recovering);
  }
  if (input.waking) return starting(null, false);
  if (progress?.status === "failed") return { kind: "failed", error: progress.error };
  if (progress?.status === "stopped" || input.sleeping) return { kind: "asleep" };
  return null;
}

export type TrevizeAutoWakeMode = "sleeping" | "reconnecting" | null;

/**
 * Whether `environmentId` can be woken now: `"sleeping"` when Trevize reported it
 * stopped, `"reconnecting"` when a managed environment dropped before sync saw it
 * stop. Mobile wakes on open; desktop and web only on a reply or the Wake button.
 */
export function resolveTrevizeAutoWakeMode(input: {
  readonly environmentId: EnvironmentId | null;
  readonly connectionPhase: EnvironmentConnectionPhase | null;
  readonly awaitingApproval?: boolean | undefined;
  readonly sync: Pick<
    TrevizeCloudSyncState,
    "sleeping" | "waking" | "progress" | "managedEnvironments"
  >;
}): TrevizeAutoWakeMode {
  const { environmentId, connectionPhase, sync } = input;
  if (
    environmentId === null ||
    connectionPhase === "connected" ||
    connectionPhase === "offline" ||
    connectionPhase === "error" ||
    connectionPhase === "unsupported" ||
    input.awaitingApproval === true
  ) {
    return null;
  }
  if (sync.waking.has(environmentId)) return null;
  if (sync.sleeping.has(environmentId)) return "sleeping";
  const progress = sync.progress.get(environmentId);
  if (progress?.status === "failed") return null;
  if (progress !== undefined && isTrevizeStartInFlight(progress)) return null;
  if (connectionPhase === "reconnecting" && sync.managedEnvironments.has(environmentId)) {
    return "reconnecting";
  }
  return null;
}

export type TrevizeSendWake = "wake" | "wait" | null;

/**
 * What a reply to a thread of `environmentId` does while it is not connected:
 * `"wake"` asks Trevize to wake it and sends once it connects, `"wait"` sends
 * once a start already in flight connects, and null leaves the send to the
 * plain not-connected handling (not Trevize, failed, offline, awaiting approval).
 */
export function resolveTrevizeSendWake(
  input: Parameters<typeof resolveTrevizeAutoWakeMode>[0],
): TrevizeSendWake {
  if (resolveTrevizeAutoWakeMode(input) !== null) return "wake";
  const { environmentId, connectionPhase, sync } = input;
  if (
    environmentId === null ||
    connectionPhase === "connected" ||
    connectionPhase === "offline" ||
    connectionPhase === "unsupported" ||
    input.awaitingApproval === true
  ) {
    return null;
  }
  const progress = sync.progress.get(environmentId);
  if (sync.waking.has(environmentId)) return "wait";
  if (progress !== undefined && isTrevizeStartInFlight(progress)) return "wait";
  return null;
}
