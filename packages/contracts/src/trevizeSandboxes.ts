import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The Trevize sign-in a client hands its own server, so agents there can start sandboxes. */
export const TrevizeServerCredential = Schema.Struct({
  baseUrl: TrimmedNonEmptyString,
  apiKey: TrimmedNonEmptyString,
});
export type TrevizeServerCredential = typeof TrevizeServerCredential.Type;

export const TrevizeSetServerCredentialInput = Schema.Struct({
  /** Null forgets it, on sign-out. */
  credential: Schema.NullOr(TrevizeServerCredential),
});
export type TrevizeSetServerCredentialInput = typeof TrevizeSetServerCredentialInput.Type;

export class TrevizeServerCredentialError extends Schema.TaggedError<TrevizeServerCredentialError>()(
  "TrevizeServerCredentialError",
  { message: Schema.String },
) {}

const TrevizeSandboxId = TrimmedNonEmptyString.annotate({
  description: "The `sandboxId` an earlier `t3_sandbox_start` returned.",
});

export const TrevizeSandboxStartInput = Schema.Struct({
  sandboxId: Schema.optional(TrevizeSandboxId),
});
export type TrevizeSandboxStartInput = typeof TrevizeSandboxStartInput.Type;

export const TrevizeSandboxStartResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("starting"),
    sandboxId: TrimmedNonEmptyString,
    retryAfterSeconds: Schema.Number,
  }),
  Schema.Struct({
    status: Schema.Literal("ready"),
    sandboxId: TrimmedNonEmptyString,
    environmentId: EnvironmentId,
    label: Schema.String,
  }),
]);
export type TrevizeSandboxStartResult = typeof TrevizeSandboxStartResult.Type;

export const TrevizeSandboxArchiveInput = Schema.Struct({ sandboxId: TrevizeSandboxId });
export type TrevizeSandboxArchiveInput = typeof TrevizeSandboxArchiveInput.Type;

export const TrevizeSandboxArchiveResult = Schema.Struct({
  sandboxId: TrimmedNonEmptyString,
  /** The environment whose link was removed, when one was linked here. */
  environmentId: Schema.NullOr(EnvironmentId),
});
export type TrevizeSandboxArchiveResult = typeof TrevizeSandboxArchiveResult.Type;
