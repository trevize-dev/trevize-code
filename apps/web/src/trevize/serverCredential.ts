import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { isElectron } from "../env";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

import { onTrevizeAccountChange } from "./accountEvents";
import { loadApiKey } from "./commands";
import { readStoredTrevizeSettings } from "./settingsStore";

const setServerCredential = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "web:trevize:set-server-credential",
  tag: WS_METHODS.trevizeSetServerCredential,
  concurrency: { mode: "latest", key: ({ environmentId }) => environmentId },
});

const connectedPrimaryAtom = Atom.make((get): EnvironmentId | null => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  const presentation = get(environmentPresentations.presentationAtom(environmentId));
  return presentation?.connection.phase === "connected" ? environmentId : null;
}).pipe(Atom.withLabel("web-trevize-connected-primary"));

const quiet = { reportFailure: false, reportDefect: false } as const;

async function pushTo(environmentId: EnvironmentId): Promise<void> {
  const key = await runAtomCommand(appAtomRegistry, loadApiKey, undefined, quiet);
  if (key._tag !== "Success") return;
  const credential = Option.match(key.value, {
    onNone: () => null,
    onSome: (apiKey) => ({ baseUrl: readStoredTrevizeSettings().baseUrl, apiKey }),
  });
  await runAtomCommand(
    appAtomRegistry,
    setServerCredential,
    { environmentId, input: { credential } },
    quiet,
  );
}

/**
 * Hands the Trevize sign-in to the desktop's own server, so its agents can start sandboxes
 * (`t3_sandbox_start`). Desktop only: there the primary environment is this machine, while a
 * browser's may be someone else's. Sent on every connect, since the server may have restarted
 * or missed a sign-out meanwhile.
 */
export function startTrevizeServerCredentialSync(): void {
  if (!isElectron) return;
  const pushNow = () => {
    const environmentId = appAtomRegistry.get(connectedPrimaryAtom);
    if (environmentId !== null) void pushTo(environmentId);
  };
  onTrevizeAccountChange(pushNow);
  let connected: EnvironmentId | null = null;
  appAtomRegistry.subscribe(
    connectedPrimaryAtom,
    (environmentId) => {
      if (environmentId === connected) return;
      connected = environmentId;
      if (environmentId !== null) void pushTo(environmentId);
    },
    { immediate: true },
  );
}
