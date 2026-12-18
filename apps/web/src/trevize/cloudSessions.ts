import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type TrevizeApi,
  TrevizeRepositoryNotConnectedError,
  TrevizeSpaces,
  TrevizeSync,
} from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, RepositoryIdentity, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { msg } from "gt-react";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShells } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  beginCloudLaunch,
  endCloudLaunch,
  setCloudLaunchPhase,
  takeCloudLaunchQueue,
} from "./cloudLaunches";
import {
  TREVIZE_SETTINGS_STORAGE_KEY,
  TrevizeClientSettings,
  archiveSession,
  defaultTrevizeSettings,
  launchSession,
  syncStateValueAtom,
} from "./commands";

const DEFAULT_SETTINGS = defaultTrevizeSettings();
const isRepositoryNotConnected = Schema.is(TrevizeRepositoryNotConnectedError);

export type CloudPlacement = TrevizeSpaces.CloudPlacement;
export const describeCloudPlacement = TrevizeSpaces.describeCloudPlacement;

export function useTrevizeClientSettings(): TrevizeSync.TrevizeClientSettings {
  return useLocalStorage(TREVIZE_SETTINGS_STORAGE_KEY, DEFAULT_SETTINGS, TrevizeClientSettings)[0];
}

/**
 * Where a cloud session for this project would run. Re-renders only when the
 * answer changes, not on every sync.
 */
export function useCloudSessionPlacement(
  repositoryIdentity: RepositoryIdentity | null | undefined,
): CloudPlacement | null {
  const { baseUrl, workspaceId } = useTrevizeClientSettings();
  const repository = TrevizeSpaces.githubRepositorySlug(repositoryIdentity);
  const placementAtom = Atom.map(syncStateValueAtom, (sync) =>
    repository === null
      ? null
      : describeCloudPlacement(sync, { baseUrl, workspaceId }, [repository]),
  ).pipe(Atom.withEquality(TrevizeSpaces.sameCloudPlacement));
  return useAtomValue(placementAtom);
}

/**
 * The `owner/repo` a cloud session for this project would clone, or null when
 * it cannot run: signed out, no workspace with environments, no GitHub
 * remote, or a repository connected to none of the workspaces.
 */
export function useCloudSessionRepository(
  repositoryIdentity: RepositoryIdentity | null | undefined,
): string | null {
  const placement = useCloudSessionPlacement(repositoryIdentity);
  return placement === null || placement.status === "not-connected"
    ? null
    : TrevizeSpaces.githubRepositorySlug(repositoryIdentity);
}

const readBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const dataUrl = String(reader.result);
      resolve(dataUrl.slice(dataUrl.indexOf(",") + 1));
    });
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(file);
  });

/** A cloud session's first-message attachments, read from the composer's files. */
export function readCloudSessionAttachments(
  attachments: ReadonlyArray<{
    readonly type: "image" | "file";
    readonly name: string;
    readonly mimeType: string;
    readonly file: File;
  }>,
): Promise<Array<TrevizeApi.TrevizeDispatchAttachment>> {
  return Promise.all(
    attachments.map(async ({ type, name, mimeType, file }) => ({
      type,
      name,
      mimeType,
      dataBase64: await readBase64(file),
    })),
  );
}

/** Opens a Trevize page in the system browser. */
export function openTrevizePage(url: string): void {
  void readLocalApi()?.shell.openExternal(url);
}

/**
 * Starts a cloud session from the draft at `key`, which shows its progress and
 * queues later sends (`cloudLaunches`). Opens the thread if `stillWanted()`,
 * else offers it on a toast. Resolves to null once launched, or to the queued
 * prompts the draft gets back when it fails.
 */
export function useLaunchCloudSession() {
  const navigate = useNavigate();
  const run = useAtomCommand(launchSession, { reportFailure: false });
  return async (
    key: string,
    input: TrevizeSync.LaunchSessionInput & { readonly displayPrompt: string },
    stillWanted: () => boolean,
  ): Promise<ReadonlyArray<string> | null> => {
    const { displayPrompt, ...launchInput } = input;
    beginCloudLaunch(key, {
      repository: input.repository,
      branch: input.branch ?? null,
      prompt: displayPrompt,
    });
    const result = await run({
      ...launchInput,
      onPhase: (phase) => setCloudLaunchPhase(key, phase),
      takeQueued: () => takeCloudLaunchQueue(key),
    });
    const launch = endCloudLaunch(key);
    if (result._tag === "Success") {
      const open = () =>
        navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(result.value) });
      if (result.value.unsent.length > 0) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: m(msg("Some queued messages were not sent")),
            description: result.value.unsent.join("\n\n"),
          }),
        );
      }
      if (stillWanted()) {
        await open();
      } else {
        const toastId = toastManager.add(
          stackedThreadToast({
            type: "success",
            title: m(msg("Cloud session started")),
            description: TrevizeSync.cloudSessionTitle(displayPrompt),
            timeout: 20_000,
            actionProps: {
              children: m(msg({ context: "verb, opens the cloud session" })`Open`),
              onClick: () => {
                toastManager.close(toastId);
                void open();
              },
            },
            data: { hideCopyButton: true },
          }),
        );
      }
      return null;
    }
    const queued = launch?.messages.slice(1).map((message) => message.text) ?? [];
    if (isAtomCommandInterrupted(result)) return queued;
    const error = squashAtomCommandFailure(result);
    const connectUrl = isRepositoryNotConnected(error) ? error.connectUrl : null;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not start cloud session")),
        description: error instanceof Error ? error.message : m(msg("Trevize did not start it.")),
        ...(connectUrl
          ? {
              actionProps: {
                children: m(msg("Connect repository")),
                onClick: () => {
                  toastManager.close(toastId);
                  openTrevizePage(connectUrl);
                },
              },
            }
          : {}),
      }),
    );
    return queued;
  };
}

const sameIds = (a: ReadonlySet<EnvironmentId>, b: ReadonlySet<EnvironmentId>) =>
  a.size === b.size && [...a].every((environmentId) => b.has(environmentId));

const cloudSessionEnvironmentIdsAtom = Atom.map(
  syncStateValueAtom,
  (sync): ReadonlySet<EnvironmentId> => new Set(sync.sessionEnvironments.keys()),
).pipe(Atom.withEquality(sameIds));

/** `readCloudSessionEnvironmentIds`, re-rendering only when the set changes. */
export function useCloudSessionEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return useAtomValue(cloudSessionEnvironmentIdsAtom);
}

/**
 * Saved environments of one-off cloud sessions. New threads never default to
 * them: their sandbox belongs to the session that started it.
 */
export function readCloudSessionEnvironmentIds(): ReadonlySet<EnvironmentId> {
  return appAtomRegistry.get(cloudSessionEnvironmentIdsAtom);
}

/**
 * Archives a cloud session in place of Settle. Needs only Trevize, so it works
 * while the sandbox sleeps. Asks first, since unpushed work goes with the
 * sandbox; a declined confirm resolves as interrupted.
 */
export function useArchiveCloudSession() {
  const run = useAtomCommand(archiveSession, { reportFailure: false });
  return async (target: ScopedThreadRef) => {
    const title = readThreadShells().find(
      (thread) => thread.environmentId === target.environmentId && thread.id === target.threadId,
    )?.title;
    const confirmed = await readLocalApi()?.dialogs.confirm(
      [
        title
          ? m(msg`Archive cloud session "${{ title }}"?`)
          : m(msg("Archive this cloud session?")),
        m(msg("Its sandbox stops and is removed. Push anything you want to keep first.")),
      ].join("\n"),
      { variant: "destructive" },
    );
    if (confirmed === false) return AsyncResult.failure(Cause.interrupt());
    const result = await run(target.environmentId);
    if (result._tag === "Success") {
      toastManager.add(
        stackedThreadToast({ type: "success", title: m(msg("Cloud session archived")) }),
      );
    }
    return result;
  };
}
