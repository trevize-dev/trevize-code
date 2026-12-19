import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { useHandoffProject } from "./useHandoffProject";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { continueThreadInCloud, useCloudHandoffOption } from "../cloud/cloudHandoff";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useThreadPullOptions } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { threadHandoffEnvironment } from "../../state/threadHandoff";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";

const TITLE = msg("Continue on another machine");

type HandoffTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/**
 * The linked machines a thread can move to. Picking one starts the move and closes the sheet;
 * the thread's own notice shows how it goes.
 */
export function ThreadHandoffSheet({ route }: StaticScreenProps<HandoffTarget>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const targets = useEnvironmentQuery(
    threadHandoffEnvironment.options({ environmentId, input: { threadId } }),
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const pull = useAtomCommand(threadHandoffEnvironment.pull, { reportFailure: false });
  // Machines this one cannot reach, such as yours from a cloud sandbox, take the thread themselves.
  const pulls = useThreadPullOptions(environmentId, targets.data?.options ?? []);
  const [picked, setPicked] = useState<EnvironmentId>();
  const [starting, setStarting] = useState<EnvironmentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A message in the outbox exists only on this device, and a moved thread refuses it.
  const outboxWaiting = useQueuedThreadKeys().has(scopedThreadKey(environmentId, threadId));
  const close = () => navigation.goBack();
  const cloud = useCloudHandoffOption({ environmentId, threadId });

  // The sandbox takes minutes to start; the thread's handoff card shows how it goes.
  const moveToCloud = (move: NonNullable<typeof cloud>["move"]) => {
    void Haptics.selectionAsync();
    void continueThreadInCloud(move);
    close();
  };

  const choose = async (target: EnvironmentId, projectId?: ProjectId) => {
    void Haptics.selectionAsync();
    setStarting(target);
    setError(null);
    const pulling = pulls.some((option) => option.environmentId === target);
    const result =
      pulling && projectId !== undefined
        ? await pull({ environmentId: target, input: { environmentId, threadId, projectId } })
        : await start({
            environmentId,
            input: {
              threadId,
              environmentId: target,
              ...(projectId === undefined ? {} : { projectId }),
            },
          });
    setStarting(null);
    if (result._tag === "Success") {
      // Dismissed meanwhile, a plain goBack would pop the screen underneath instead.
      if (navigation.isFocused()) close();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt`Could not move the thread.`);
  };

  const options = [...(targets.data?.options ?? []), ...pulls];
  const chosen = options.find((option) => option.environmentId === picked);
  const needsProject = chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    { environmentId, threadId },
    picked,
    needsProject,
    starting !== null || outboxWaiting,
    chosen?.projectChoices,
  );
  // A pulled thread lands in an existing project: cloning one first only knows how to push.
  const clone = pulls.some((option) => option.environmentId === picked) ? undefined : project.clone;
  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      <Text className="pb-2 text-sm leading-normal text-foreground-secondary">
        <T>
          The thread moves with its conversation and its code, including commits you have not pushed
          and uncommitted changes. This copy becomes read-only.
        </T>
      </Text>
      {outboxWaiting ? (
        <Text accessibilityRole="alert" className="pt-2 text-sm text-danger-foreground">
          <T>A message is still waiting to send from this device. Send or discard it first.</T>
        </Text>
      ) : null}
      {cloud === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: cloud.option.reason !== null || outboxWaiting }}
          disabled={cloud.option.reason !== null || starting !== null || outboxWaiting}
          onPress={() => moveToCloud(cloud.move)}
          className="border-b border-border py-3.5 active:opacity-70 disabled:opacity-50"
        >
          <Text className="text-base font-t3-bold text-foreground">{cloud.option.label}</Text>
          <Text className="text-xs text-foreground-muted">
            {cloud.option.reason ?? gt`A new sandbox for ${{ repository: cloud.move.repository }}`}
          </Text>
        </Pressable>
      )}
      {cloud?.connectUrl ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => void tryOpenExternalUrl(cloud.connectUrl!)}
          className="py-2 active:opacity-70"
        >
          <Text className="text-sm text-foreground underline">
            <T>Connect it in Trevize</T>
          </Text>
        </Pressable>
      ) : null}
      {targets.data === null && pulls.length === 0 ? (
        <Text className="pt-4 text-sm text-foreground-muted">
          {targets.error ?? gt`Asking linked machines…`}
        </Text>
      ) : options.length === 0 && cloud === null ? (
        <Text className="pt-4 text-sm text-foreground-muted">
          <T>This machine has no linked machines. Link one in Settings on desktop or web.</T>
        </Text>
      ) : (
        options.map((option) => {
          const disabled =
            (option.reason !== null && !option.projectSelectionRequired) ||
            starting !== null ||
            outboxWaiting;
          return (
            <Pressable
              key={option.environmentId}
              accessibilityRole="button"
              accessibilityState={{ disabled, busy: starting === option.environmentId }}
              disabled={disabled}
              onPress={() => {
                if (option.projectSelectionRequired) setPicked(option.environmentId);
                else void choose(option.environmentId);
              }}
              className="border-b border-border py-3.5 active:opacity-70 disabled:opacity-50"
            >
              <Text className="text-base font-t3-bold text-foreground">
                {starting === option.environmentId
                  ? gt`Moving to ${{ machine: option.label }}…`
                  : option.label}
              </Text>
              {option.reason === null ? null : (
                <Text className="text-xs text-foreground-muted">{option.reason}</Text>
              )}
            </Pressable>
          );
        })
      )}
      {project.picker}
      {needsProject && picked !== undefined && (clone || project.projectId) ? (
        <Button
          label={clone ? gt`Add project and move` : gt`Move`}
          tone="primary"
          disabled={starting !== null || outboxWaiting}
          onPress={() => {
            if (clone) clone();
            else void choose(picked, project.projectId);
          }}
        />
      ) : null}
      {error === null ? null : (
        <Text accessibilityRole="alert" className="pt-3 text-sm text-danger-foreground">
          {error}
        </Text>
      )}
    </ScrollView>
  );

  if (Platform.OS === "ios") {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader presentation="native" title={m(TITLE)} onClose={close} />
        {content}
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-header">
      <NativeStackScreenOptions options={{ sheetCornerRadius: 28 }} />
      <AppBar sheet title={m(TITLE)} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
