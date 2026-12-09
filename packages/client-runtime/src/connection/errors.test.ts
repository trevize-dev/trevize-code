import { RelayEnvironmentConnectNotAuthorizedError } from "@t3tools/contracts/relay";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { environmentMismatchError, mapManagedRelayError } from "./errors.ts";
import { ManagedRelayRequestFailedError } from "../relay/managedRelay.ts";

describe("mapManagedRelayError", () => {
  it("retries a tunnel that is still being set up, and blocks other refusals", () => {
    const mapConnectRefusal = (reason: RelayEnvironmentConnectNotAuthorizedError["reason"]) => {
      const relayError = new RelayEnvironmentConnectNotAuthorizedError({
        code: "environment_connect_not_authorized",
        reason,
        traceId: "trace-connect-refused",
      });
      return mapManagedRelayError(
        new ManagedRelayRequestFailedError({
          action: "connect relay environment",
          cause: relayError,
          relayError,
        }),
      );
    };

    expect(mapConnectRefusal("managed_endpoint_allocation_not_ready")).toMatchObject({
      _tag: "ConnectionTransientError",
      reason: "endpoint-unavailable",
      detail: "The environment's T3 Connect tunnel is still being set up.",
      traceId: "trace-connect-refused",
    });
    expect(mapConnectRefusal("endpoint_provider_not_managed")).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
      detail: expect.stringContaining("turn T3 Connect on"),
    });
    expect(mapConnectRefusal(undefined)).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
    });
  });
});

describe("environmentMismatchError", () => {
  it("names the environment the address answers as", () => {
    const error = environmentMismatchError({
      expected: EnvironmentId.make("saved"),
      actual: EnvironmentId.make("reached"),
      answeredByAddress: true,
    });

    expect(error.reason).toBe("configuration");
    expect(error.reachedEnvironmentId).toBe("reached");
  });

  it("names no reached environment for a saved route that disagrees with its target", () => {
    const error = environmentMismatchError({
      expected: EnvironmentId.make("saved"),
      actual: EnvironmentId.make("profile"),
    });

    expect(error.reachedEnvironmentId).toBeUndefined();
  });
});
