import { TrevizeStartNotice } from "@t3tools/client-runtime/trevize";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { getMessages, msg, T } from "gt-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";
import * as Trevize from "./commands";

export type TrevizeSleepState = "sleeping" | "waking" | null;

/**
 * Whether a saved environment is a stopped Trevize environment. A connected
 * environment never sleeps, whatever the last Trevize listing said.
 */
export function useTrevizeSleepState(
  environmentId: EnvironmentId | null,
  connected: boolean,
): TrevizeSleepState {
  const sync = useAtomValue(Trevize.syncStateValueAtom);
  if (environmentId === null || connected) return null;
  if (sync.waking.has(environmentId)) return "waking";
  return sync.sleeping.has(environmentId) ? "sleeping" : null;
}

/**
 * What Trevize reports about a saved environment that is not connected:
 * asleep, starting (with its step, and whether it is recovering on a new
 * sandbox), or failed. Null for a connected or non-Trevize environment.
 */
export function useTrevizeEnvironmentNotice(
  environmentId: EnvironmentId | null,
  connected: boolean,
): TrevizeStartNotice.TrevizeEnvironmentNotice | null {
  const sync = useAtomValue(Trevize.syncStateValueAtom);
  if (environmentId === null || connected) return null;
  return TrevizeStartNotice.resolveTrevizeEnvironmentNotice({
    progress: sync.progress.get(environmentId),
    waking: sync.waking.has(environmentId),
    sleeping: sync.sleeping.has(environmentId),
  });
}

export function reportWakeFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  void getMessages().then((m) =>
    toastManager.add({
      type: "error",
      title: m(msg("Could not wake environment")),
      description: error instanceof Error ? error.message : m(msg("Trevize did not wake it.")),
    }),
  );
}

/**
 * Wakes a sleeping (or freshly stopped) Trevize environment once per disconnect
 * cycle, e.g. when one of its threads opens.
 */
export function useWakeSleepingTrevizeEnvironment(
  environmentId: EnvironmentId | null,
  connectionPhase: EnvironmentConnectionPhase | null,
  awaitingApproval?: boolean,
) {
  const sync = useAtomValue(Trevize.syncStateValueAtom);
  const mode = TrevizeStartNotice.resolveTrevizeAutoWakeMode({
    environmentId,
    connectionPhase,
    awaitingApproval,
    sync,
  });
  const wake = useAtomCommand(Trevize.wakeEnvironment, { reportFailure: false });
  const attempted = useRef<{
    readonly environmentId: EnvironmentId;
    readonly mode: Exclude<TrevizeStartNotice.TrevizeAutoWakeMode, null>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks Trevize to wake a sleeping or freshly-stopped environment when opened
  useEffect(() => {
    // Forget the attempt once connected (or unset), so a later sleep wakes again.
    if (connectionPhase === "connected" || environmentId === null) {
      attempted.current = null;
      return;
    }
    if (mode === null) return;
    if (
      attempted.current !== null &&
      attempted.current.environmentId === environmentId &&
      (attempted.current.mode === mode || attempted.current.mode === "sleeping")
    ) {
      return;
    }
    attempted.current = { environmentId, mode };
    void wake(environmentId).then((result) => {
      if (mode === "sleeping") reportWakeFailure(result);
    });
  }, [connectionPhase, environmentId, mode, wake]);
}

export function TrevizeWakeButton({
  environmentId,
  sleep,
}: {
  readonly environmentId: EnvironmentId;
  readonly sleep: TrevizeSleepState;
}) {
  const wake = useAtomCommand(Trevize.wakeEnvironment, { reportFailure: false });
  if (sleep === null) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={sleep === "waking"}
      onClick={() => void wake(environmentId).then(reportWakeFailure)}
    >
      {sleep === "waking" ? <Spinner size="sm" /> : null}
      <T>Wake</T>
    </Button>
  );
}
