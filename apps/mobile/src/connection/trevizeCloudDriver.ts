import { TrevizeCloudDriver } from "@t3tools/client-runtime/trevize";

import {
  resolveMobileTrevizeCloudAdapterOverrides,
  resolveMobileTrevizeCloudServerUrl,
} from "../features/cloud/trevizeSettingsStore";

type ConnectionDriverService = Parameters<
  typeof TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud
>[0];

export function decorateMobileConnectionDriver(base: ConnectionDriverService) {
  return TrevizeCloudDriver.decorateConnectionDriverForTrevizeCloud(base, {
    getCloudServerUrl: () => resolveMobileTrevizeCloudServerUrl(),
    getAdapterOverrides: () => resolveMobileTrevizeCloudAdapterOverrides(),
  });
}
