import {
  TrimmedNonEmptyString,
  WS_METHODS,
  WsRpcGroup,
  type ProjectId,
  type ProviderRuntimeModeLimitsResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcSchema from "effect/rpc/RpcSchema";
import * as Stream from "effect/Stream";

import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { TrevizeApiConfig } from "./api.ts";
import type { TrevizeCloudProjectRef, TrevizeWorkspaceId } from "./refs.ts";

/** Owning workspace metadata for a Trevize Cloud project. */
export interface TrevizeCloudProjectWorkspaceInfo {
  readonly ref: TrevizeCloudProjectRef;
  readonly workspaceId: TrevizeWorkspaceId;
  readonly workspaceSlug: string;
  readonly workspaceName: string;
  readonly projectId: ProjectId;
  readonly projectName: string;
}

export const DEFAULT_TREVIZE_CLOUD_SERVER_URL = "https://cloud.trevize.dev";

export interface ResolveTrevizeCloudServerUrlInput {
  readonly configuredUrl?: string | null | undefined;
  readonly buildDefaultUrl?: string | null | undefined;
}

/**
 * Resolves the effective Trevize Cloud server URL. Unset (`null`/`undefined`)
 * falls back to `buildDefaultUrl` and then `DEFAULT_TREVIZE_CLOUD_SERVER_URL`;
 * explicit strings (including empty/invalid) stay intact for validation.
 */
export function resolveTrevizeCloudServerUrl(
  input: ResolveTrevizeCloudServerUrlInput = {},
): string {
  if (input.configuredUrl !== null && input.configuredUrl !== undefined) {
    return input.configuredUrl;
  }
  const buildDefault = input.buildDefaultUrl?.trim() ?? "";
  if (buildDefault.length > 0) {
    return buildDefault;
  }
  return DEFAULT_TREVIZE_CLOUD_SERVER_URL;
}

export function normalizeCloudServerUrl(
  raw: string | null | undefined,
): { readonly httpBaseUrl: string; readonly wsBaseUrl: string } | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length === 0) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const pathname = url.pathname.replace(/\/+$/u, "");
    const httpBaseUrl = `${url.origin}${pathname}`;
    const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
    const wsBaseUrl = `${wsProtocol}//${url.host}${pathname}`;
    return { httpBaseUrl, wsBaseUrl };
  } catch {
    return null;
  }
}

/** Convenience helper to build a `TrevizeApiConfig` from a bearer route's URL and token. */
export function cloudApiConfigFromPrepared(input: {
  readonly httpBaseUrl: string;
  readonly token: string;
}): TrevizeApiConfig {
  return {
    baseUrl: TrimmedNonEmptyString.make(input.httpBaseUrl),
    apiKey: input.token,
  };
}

const NO_RUNTIME_MODE_LIMITS: ProviderRuntimeModeLimitsResult = { limits: [] };

const ATTACHMENT_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.attachmentsCreateUploadUrl,
  WS_METHODS.attachmentsDelete,
  WS_METHODS.assetsCreateUrl,
  WS_METHODS.assetsPersistChatAttachments,
]);

/** Explicit error for RPC methods still on the adapter or retired from it. */
export function makeCloudAdapterUnsupportedError(method: string): RpcClientError.RpcClientError {
  return new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({
      message: ATTACHMENT_METHODS.has(method)
        ? "Attachments are not supported in Trevize Cloud threads yet. Remove them to send."
        : `Trevize Cloud does not support RPC method "${method}".`,
      cause: undefined,
    }),
  });
}

/**
 * Remaining adapter-only RPC client covering methods without native cloud-server
 * parity yet (attachments, settings/keybindings/runtime mode limits, and diffs).
 */
export function makeTrevizeCloudAdapterClient(): WsRpcProtocolClient {
  const handlers: Record<string, (...args: ReadonlyArray<never>) => unknown> = {
    [WS_METHODS.serverGetProviderRuntimeModeLimits]: () => Effect.succeed(NO_RUNTIME_MODE_LIMITS),
  };
  return new Proxy(handlers, {
    get(target, prop) {
      if (typeof prop !== "string") return undefined;
      if (Object.hasOwn(target, prop)) {
        return target[prop];
      }
      const rpc = WsRpcGroup.requests.get(prop);
      const isStream = rpc !== undefined && RpcSchema.isStreamSchema(rpc.successSchema);
      return isStream
        ? () => Stream.fail(makeCloudAdapterUnsupportedError(prop))
        : () => Effect.fail(makeCloudAdapterUnsupportedError(prop));
    },
  }) as unknown as WsRpcProtocolClient;
}
