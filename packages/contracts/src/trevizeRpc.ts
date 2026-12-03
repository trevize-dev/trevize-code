// Trevize-only WebSocket RPCs. rpc.ts and clientRpcPermissions.ts merge these in with one
// line each, so adding one here never conflicts with an upstream sync.
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthAccessWriteScope,
  AuthTerminalOperateScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { RemoteDesktopError, RemoteDesktopPrepareResult } from "./remoteDesktop.ts";
import {
  TrevizeServerCredentialError,
  TrevizeSetServerCredentialInput,
} from "./trevizeSandboxes.ts";

export const TREVIZE_WS_METHODS = {
  desktopPrepare: "desktop.prepare",
  trevizeSetServerCredential: "trevize.setServerCredential",
} as const;

const WsDesktopPrepareRpc = Rpc.make(TREVIZE_WS_METHODS.desktopPrepare, {
  payload: Schema.Struct({}),
  success: RemoteDesktopPrepareResult,
  error: Schema.Union([RemoteDesktopError, EnvironmentAuthorizationError]),
});

const WsTrevizeSetServerCredentialRpc = Rpc.make(TREVIZE_WS_METHODS.trevizeSetServerCredential, {
  payload: TrevizeSetServerCredentialInput,
  success: Schema.Struct({}),
  error: Schema.Union([TrevizeServerCredentialError, EnvironmentAuthorizationError]),
});

export const TrevizeRpcGroup = RpcGroup.make(WsDesktopPrepareRpc, WsTrevizeSetServerCredentialRpc);

/** Incremental client enforcement; the server still authorizes every request. */
export const TREVIZE_CLIENT_GUARDED_RPC_SCOPES = {
  // Preparing a remote desktop enables interactive desktop access, like a terminal.
  [TREVIZE_WS_METHODS.desktopPrepare]: AuthTerminalOperateScope,
  // Lets every agent here start Trevize sandboxes and link them: Settings' bar, like a link.
  [TREVIZE_WS_METHODS.trevizeSetServerCredential]: AuthAccessWriteScope,
} as const;
