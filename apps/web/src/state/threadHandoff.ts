import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { createThreadHandoffEnvironmentAtoms } from "@t3tools/client-runtime/state/peerLinks";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { registerThreadOverlay } from "../components/chat/threadOverlayRetention";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";

export const threadHandoffEnvironment = createThreadHandoffEnvironmentAtoms(connectionAtomRuntime);

/** Whether `environmentId` offers links and this client may move its threads over one. */
export const canMoveThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      offersLinkedEnvironments(
        get(environmentPresentations.serverConfigsAtom).get(environmentId),
      ) && get(threadHandoffEnvironment.start.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`thread-handoff:available:${environmentId}`)),
);

export function readCanMoveThreads(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canMoveThreadsAtom(environmentId));
}

export interface ThreadHandoffDialogRequest {
  readonly threadRef: ScopedThreadRef;
  readonly preferCloud?: boolean;
}

/**
 * Which thread has the "Continue on another machine" dialog open. The thread menu and the
 * command palette both close as their command runs, so the root renders the dialog once.
 */
export const threadHandoffDialogRequestAtom = Atom.make<ThreadHandoffDialogRequest | null>(
  null,
).pipe(Atom.keepAlive, Atom.withLabel("thread-handoff:dialog-request"));

registerThreadOverlay((threadKey) => {
  const current = appAtomRegistry.get(threadHandoffDialogRequestAtom);
  if (current !== null && scopedThreadKey(current.threadRef) !== threadKey) {
    appAtomRegistry.set(threadHandoffDialogRequestAtom, null);
  }
});

export function openThreadHandoffDialog(
  threadRef: ScopedThreadRef,
  options?: { readonly preferCloud?: boolean },
): void {
  appAtomRegistry.set(threadHandoffDialogRequestAtom, {
    threadRef,
    ...(options?.preferCloud ? { preferCloud: true } : {}),
  });
}

export function closeThreadHandoffDialog(): void {
  appAtomRegistry.set(threadHandoffDialogRequestAtom, null);
}

/** Failed moves whose notice the user closed. The thread keeps the failure until it moves again. */
export const dismissedThreadHandoffsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-handoff:dismissed"),
);
