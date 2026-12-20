import type { TrevizeDeviceSignIn } from "@t3tools/client-runtime/trevize";
import { T, useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Linking, Text, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { useAtomCommand } from "../../state/use-atom-command";
import { T3ConnectProfilePage } from "./T3ConnectProfilePage";
import * as Trevize from "./trevize";
import { trevizeAccountSource, useAuth } from "./trevizeAccount";

// Trevize: T3 Connect signs in with a Trevize account. Clerk's native sign-in and
// profile views are replaced by a device sign-in and the T3 Connect page.

/** Sign-in or the profile. Signing in or out finishes its job, so it closes. */
export function AccountView(props: { readonly onClose: () => void }) {
  const { isLoaded, isSignedIn } = useAuth();
  // Fixed once the account loads, so signing out closes the profile instead of flashing the
  // sign-in form, and signing in closes before onboarding presents its own sheet.
  const [shownSignedIn, setShownSignedIn] = useState<boolean | null>(null);
  if (isLoaded && shownSignedIn === null) setShownSignedIn(isSignedIn === true);
  const { onClose } = props;

  // The sign-in form and the T3 Connect page each change the account, so this follows its store.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the sheet when the Trevize account store reports a sign-in or sign-out
  useEffect(() => {
    if (shownSignedIn !== null && isLoaded && (isSignedIn === true) !== shownSignedIn) onClose();
  }, [isLoaded, isSignedIn, onClose, shownSignedIn]);

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      {shownSignedIn === null ? null : shownSignedIn ? <TrevizeProfile /> : <TrevizeSignIn />}
    </View>
  );
}

function TrevizeProfile() {
  const signOut = useAtomCommand(Trevize.signOut);
  const gt = useGT();

  return (
    <View collapsable={false} className="flex-1">
      <T3ConnectProfilePage />
      <View className="border-t border-clerk-border px-6 py-4">
        <Button
          label={gt`Sign out of Trevize`}
          tone="danger"
          fullWidth
          onPress={() => {
            void signOut().then(() => trevizeAccountSource.refresh());
          }}
        />
      </View>
    </View>
  );
}

function TrevizeSignIn() {
  const startDeviceSignIn = useAtomCommand(Trevize.startDeviceSignIn, { reportFailure: false });
  const completeDeviceSignIn = useAtomCommand(Trevize.completeDeviceSignIn, {
    reportFailure: false,
  });
  const [pending, setPending] = useState<TrevizeDeviceSignIn | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const gt = useGT();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops polling for approval when the sheet goes away
  useEffect(() => () => abort.current?.abort(), []);

  const begin = async () => {
    setError(null);
    const started = await startDeviceSignIn();
    if (started._tag !== "Success") {
      setError(gt`Could not reach Trevize. Check your connection and try again.`);
      return;
    }
    const signIn = started.value;
    setPending(signIn);
    void Linking.openURL(signIn.verificationUrl).catch(() => undefined);
    const controller = new AbortController();
    abort.current = controller;
    const completed = await completeDeviceSignIn({ signIn, signal: controller.signal });
    if (controller.signal.aborted) return;
    setPending(null);
    if (completed._tag === "Success") trevizeAccountSource.refresh();
    else setError(gt`Sign-in did not finish. Try again.`);
  };

  return (
    <View collapsable={false} className="flex-1 gap-4 px-6 py-8">
      <Text className="text-lg font-semibold text-clerk-foreground">
        <T>Sign in with Trevize</T>
      </Text>
      <Text className="text-base text-clerk-foreground-muted">
        <T>T3 Connect uses your Trevize account to reach your environments from anywhere.</T>
      </Text>
      {pending ? (
        <>
          <Text className="text-base text-clerk-foreground-muted">
            <T>Approve this code in your browser:</T>
          </Text>
          <Text selectable className="text-2xl font-semibold tracking-widest text-clerk-foreground">
            {pending.userCode}
          </Text>
          <Button
            label={gt`Open Trevize`}
            fullWidth
            onPress={() => void Linking.openURL(pending.verificationUrl).catch(() => undefined)}
          />
          <Button
            label={gt`Cancel`}
            tone="text"
            fullWidth
            onPress={() => {
              abort.current?.abort();
              setPending(null);
            }}
          />
        </>
      ) : (
        <Button label={gt`Sign in`} tone="primary" fullWidth onPress={() => void begin()} />
      )}
      {error ? <Text className="text-sm text-danger">{error}</Text> : null}
    </View>
  );
}
