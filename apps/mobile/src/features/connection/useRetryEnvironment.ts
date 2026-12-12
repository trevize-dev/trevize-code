import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";

import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";
import * as Trevize from "../cloud/trevize";

export function useRetryEnvironment() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const trevizeSync = useAtomValue(Trevize.syncStateValueAtom);
  const retryNow = useAtomCommand(environmentCatalog.retryNow, "environment retry");
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled, "environment toggle");
  const wake = useAtomCommand(Trevize.wakeEnvironment, "Trevize wake");

  return (environmentId: EnvironmentId) => {
    // A retry does nothing while the environment is switched off.
    if (catalog.entries.get(environmentId)?.enabled === false) {
      return setEnabled({ environmentId, enabled: true });
    }
    // Trevize: sync pauses retries for a sleeping sandbox; only a wake brings it back.
    if (trevizeSync.sleeping.has(environmentId)) return wake(environmentId);
    return retryNow(environmentId);
  };
}
