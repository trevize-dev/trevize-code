import { TrevizeCloudProjection } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId } from "@t3tools/contracts";

/**
 * Trevize Cloud threads run in sandboxes Trevize manages, reached through its
 * API rather than a T3 server: fork, rewind, queued-run edits and title
 * regeneration have no Trevize endpoint yet, so their controls stay hidden.
 */
export function isTrevizeCloudEnvironment(environmentId: EnvironmentId | null | undefined) {
  return environmentId === TrevizeCloudProjection.TREVIZE_CLOUD_ENVIRONMENT_ID;
}
