// Trevize-only WebSocket RPC handlers and their trace labels (see contracts' trevizeRpc.ts).
// ws.ts and RpcInstrumentation.ts spread these in with one line each.
import { type TrevizeServerCredential, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as RemoteDesktopService from "../desktop/RemoteDesktopService.ts";
import * as TrevizeSandboxes from "./TrevizeSandboxes.ts";

export const TREVIZE_RPC_AGGREGATES = {
  [WS_METHODS.desktopPrepare]: "desktop",
  [WS_METHODS.trevizeSetServerCredential]: "trevize",
} as const;

export const makeTrevizeWsHandlers = Effect.gen(function* () {
  const remoteDesktop = yield* RemoteDesktopService.RemoteDesktopService;
  return {
    [WS_METHODS.desktopPrepare]: () => remoteDesktop.prepare,
    [WS_METHODS.trevizeSetServerCredential]: ({
      credential,
    }: {
      readonly credential: TrevizeServerCredential | null;
    }) => TrevizeSandboxes.setCredential(credential).pipe(Effect.as({})),
  };
});
