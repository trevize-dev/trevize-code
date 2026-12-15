import { EnvironmentId, ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { normalizeTrevizeBaseUrl, type TrevizeApiConfig } from "./api.ts";

const makeTrevizeId = <Brand extends string>(brand: Parameters<typeof Schema.brand<Brand>>[0]) =>
  TrimmedNonEmptyString.pipe(Schema.brand<Brand>(brand));

/**
 * Stable identifier for the authenticated Trevize principal (derived from the
 * account or a non-reversible credential fingerprint so raw keys never enter
 * cache keys or diagnostics).
 */
export const TrevizePrincipalId = makeTrevizeId("TrevizePrincipalId");
export type TrevizePrincipalId = typeof TrevizePrincipalId.Type;

/** Stable Trevize workspace identifier (never a sandbox id). */
export const TrevizeWorkspaceId = makeTrevizeId("TrevizeWorkspaceId");
export type TrevizeWorkspaceId = typeof TrevizeWorkspaceId.Type;

/** Stable Trevize cloud project identifier. */
export const TrevizeCloudProjectId = makeTrevizeId("TrevizeCloudProjectId");
export type TrevizeCloudProjectId = typeof TrevizeCloudProjectId.Type;

/**
 * Stable Trevize cloud thread identifier persisted by Trevize. Kept distinct
 * from the runtime `ThreadId` inside a sandbox so links and state never depend
 * on ephemeral runtime or sandbox identities.
 */
export const TrevizeCloudThreadId = makeTrevizeId("TrevizeCloudThreadId");
export type TrevizeCloudThreadId = typeof TrevizeCloudThreadId.Type;

/** Stable Trevize cloud environment identifier (never a sandbox address). */
export const TrevizeCloudEnvironmentId = makeTrevizeId("TrevizeCloudEnvironmentId");
export type TrevizeCloudEnvironmentId = typeof TrevizeCloudEnvironmentId.Type;

/**
 * Stable typed reference to a Trevize Cloud project on the single
 * `trevize-cloud` environment connection.
 */
export const TrevizeCloudProjectRef = Schema.Struct({
  environmentId: EnvironmentId,
  workspaceId: TrevizeWorkspaceId,
  projectId: TrevizeCloudProjectId,
  /** T3 runtime project id exposed on `OrchestrationProjectShell`. */
  runtimeProjectId: ProjectId,
});
export type TrevizeCloudProjectRef = typeof TrevizeCloudProjectRef.Type;

/**
 * Stable typed reference to a Trevize Cloud thread. Preserves both the stable
 * Trevize thread id (`trevizeThreadId`) and the runtime `ThreadId` separately,
 * owned by a specific workspace and project, with no sandbox id as identity.
 */
export const TrevizeCloudThreadRef = Schema.Struct({
  environmentId: EnvironmentId,
  workspaceId: TrevizeWorkspaceId,
  projectId: TrevizeCloudProjectId,
  trevizeThreadId: TrevizeCloudThreadId,
  runtimeThreadId: ThreadId,
});
export type TrevizeCloudThreadRef = typeof TrevizeCloudThreadRef.Type;

/** Stable typed reference to a Trevize Cloud environment connection. */
export const TrevizeCloudEnvironmentRef = Schema.Struct({
  environmentId: EnvironmentId,
  workspaceId: Schema.optionalKey(TrevizeWorkspaceId),
  cloudEnvironmentId: Schema.optionalKey(TrevizeCloudEnvironmentId),
});
export type TrevizeCloudEnvironmentRef = typeof TrevizeCloudEnvironmentRef.Type;

export function makeCloudProjectRef(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: string;
  readonly projectId: string;
}): TrevizeCloudProjectRef {
  return {
    environmentId: input.environmentId,
    workspaceId: TrevizeWorkspaceId.make(input.workspaceId),
    projectId: TrevizeCloudProjectId.make(input.projectId),
    runtimeProjectId: ProjectId.make(input.projectId),
  };
}

export function makeCloudThreadRef(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly trevizeThreadId: string;
  readonly runtimeThreadId: string;
}): TrevizeCloudThreadRef {
  return {
    environmentId: input.environmentId,
    workspaceId: TrevizeWorkspaceId.make(input.workspaceId),
    projectId: TrevizeCloudProjectId.make(input.projectId),
    trevizeThreadId: TrevizeCloudThreadId.make(input.trevizeThreadId),
    runtimeThreadId: ThreadId.make(input.runtimeThreadId),
  };
}

export function makeCloudEnvironmentRef(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId?: string;
  readonly cloudEnvironmentId?: string;
}): TrevizeCloudEnvironmentRef {
  return {
    environmentId: input.environmentId,
    ...(input.workspaceId !== undefined
      ? { workspaceId: TrevizeWorkspaceId.make(input.workspaceId) }
      : {}),
    ...(input.cloudEnvironmentId !== undefined
      ? { cloudEnvironmentId: TrevizeCloudEnvironmentId.make(input.cloudEnvironmentId) }
      : {}),
  };
}

/**
 * Deterministic 64-bit FNV-1a hex fingerprint used when a caller does not
 * provide an explicit principal id, so caches and subscriptions stay isolated
 * per credential without embedding raw API keys in keys or logs.
 */
function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function principalIdForApiConfig(config: TrevizeApiConfig): TrevizePrincipalId {
  let origin = config.baseUrl.trim();
  try {
    origin = normalizeTrevizeBaseUrl(config.baseUrl);
  } catch {
    // Keep the trimmed string when callers pass a synthetic test URL.
  }
  const digest = fnv1a64Hex(`${origin}\0${config.apiKey.trim()}`);
  return TrevizePrincipalId.make(`principal:${digest}`);
}
