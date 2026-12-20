import { type ReactNode, useEffect, useRef, useState } from "react";

// Trevize: the hosted web app (v2.trevize.dev) is only usable signed in to
// Trevize. The desktop app is not gated; it signs in from Settings.
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { TrevizeDeviceSignIn } from "@t3tools/client-runtime/trevize";
import type * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useMessages } from "gt-react";

import { onTrevizeAccountChange } from "./accountEvents";
import * as Trevize from "./commands";

import { APP_BASE_NAME } from "~/branding";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAtomCommand } from "~/state/use-atom-command";

onTrevizeAccountChange(() => appAtomRegistry.refresh(Trevize.hasCredentialAtom));

type SignInState =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | { readonly kind: "waiting"; readonly signIn: TrevizeDeviceSignIn };

function failureMessage(failure: { readonly cause: Cause.Cause<unknown> }, fallback: string) {
  const error = squashAtomCommandFailure(failure);
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Shows `children` once this device holds a Trevize credential, and the
 * sign-in page until then. Renders nothing while the credential store loads,
 * so a signed-in reload never flashes the sign-in page.
 */
export function HostedSignInGate({ children }: { readonly children: ReactNode }) {
  const result = useAtomValue(Trevize.hasCredentialAtom);
  const signedIn = AsyncResult.value(result);
  if (Option.isNone(signedIn)) return null;
  return signedIn.value ? children : <HostedSignInPage />;
}

/**
 * Signs in with Trevize's device grant: Trevize opens in a new tab with the
 * code filled in, the user approves it there (signing in to Trevize first if
 * needed), and this page picks the session up.
 */
function HostedSignInPage() {
  const m = useMessages();
  const startDeviceSignIn = useAtomCommand(Trevize.startDeviceSignIn, {
    reportFailure: false,
  });
  const completeDeviceSignIn = useAtomCommand(Trevize.completeDeviceSignIn, {
    reportFailure: false,
  });
  const [state, setState] = useState<SignInState>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the pending device sign-in on unmount
  useEffect(() => () => pending.current?.abort(), []);

  const signIn = async () => {
    // Open the tab inside the click: a tab opened after an await is blocked as a popup.
    const approvalTab = window.open("about:blank", "_blank");
    setError(null);
    setState({ kind: "starting" });
    const started = await startDeviceSignIn(Trevize.defaultTrevizeBaseUrl());
    if (started._tag !== "Success") {
      approvalTab?.close();
      setState({ kind: "idle" });
      if (!isAtomCommandInterrupted(started)) {
        setError(failureMessage(started, m(msg("Could not start signing in to Trevize."))));
      }
      return;
    }
    if (approvalTab !== null) {
      approvalTab.opener = null;
      approvalTab.location.href = started.value.verificationUrl;
    }
    const controller = new AbortController();
    pending.current = controller;
    setState({ kind: "waiting", signIn: started.value });
    const result = await completeDeviceSignIn({
      signIn: started.value,
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    pending.current = null;
    setState({ kind: "idle" });
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      setError(failureMessage(result, m(msg("Could not sign in to Trevize."))));
    }
    // On success the credential is saved and the gate shows the app.
  };

  const cancel = () => {
    pending.current?.abort();
    pending.current = null;
    setState({ kind: "idle" });
  };

  return (
    <div className="flex h-dvh items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-background px-4 py-10 text-foreground">
      <section className="dialog-glass w-full max-w-sm rounded-2xl border p-6">
        <span className="text-lg font-medium tracking-tight">{APP_BASE_NAME}</span>
        <h1 className="mt-6 text-xl leading-tight font-semibold">
          <T>Sign in to continue</T>
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          <T>Use your Trevize account to open your cloud sessions and spaces.</T>
        </p>

        {state.kind === "waiting" ? (
          <div className="mt-6 grid gap-3">
            <p className="text-sm text-muted-foreground">
              <T>Approve this code in the Trevize tab to finish signing in.</T>
            </p>
            <div className="flex items-center gap-3">
              <span className="font-mono text-lg tracking-widest">{state.signIn.userCode}</span>
              <Spinner size="sm" />
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                render={
                  <a
                    href={state.signIn.verificationUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                <T>Open Trevize</T>
              </Button>
              <Button size="sm" variant="ghost-muted" onClick={cancel}>
                <T>Cancel</T>
              </Button>
            </div>
          </div>
        ) : (
          <Button
            className="mt-6 w-full"
            disabled={state.kind === "starting"}
            onClick={() => void signIn()}
          >
            {state.kind === "starting" ? <Spinner size="sm" /> : null}
            <T>Sign in with Trevize</T>
          </Button>
        )}

        {error !== null ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </section>
    </div>
  );
}
