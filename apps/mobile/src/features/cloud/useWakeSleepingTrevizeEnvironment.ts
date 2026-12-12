import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { TrevizeStartNotice } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import { useAtomCommand } from "../../state/use-atom-command";
import * as Trevize from "./trevize";

/**
 * Trevize: wakes a sleeping (or freshly stopped) Trevize environment once per
 * disconnect cycle, e.g. when one of its threads opens.
 */
export function useWakeSleepingTrevizeEnvironment(
  environmentId: EnvironmentId | null,
  connectionPhase: EnvironmentConnectionPhase | null,
  awaitingApproval: boolean,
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
    void wake(environmentId);
  }, [connectionPhase, environmentId, mode, wake]);
}
