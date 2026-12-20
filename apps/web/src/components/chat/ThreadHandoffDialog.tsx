import { useAtomValue } from "@effect/atom-react";
import { defaultHandoffTarget } from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { TrevizeCloudHandoff } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { useEnvironmentMachines } from "~/state/environments";
import { useThreadPullOptions } from "~/state/peerLinks";
import { useEnvironmentQuery } from "~/state/query";
import { threadHandoffDialog, threadHandoffEnvironment } from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { continueThreadInCloud, useCloudHandoffOption } from "~/trevize/cloudHandoff";
import { openTrevizePage } from "~/trevize/cloudSessions";
import { DialogWindow } from "../DialogWindow";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { useHandoffProject } from "./useHandoffProject";
import { stackedThreadToast, toastManager } from "../ui/toast";

export function ThreadHandoffDialogHost() {
  const request = useAtomValue(threadHandoffDialog.atom);
  if (request === null) return null;
  const close = () => threadHandoffDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ThreadHandoffDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

function ThreadHandoffDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const machines = useEnvironmentMachines();
  const targets = useEnvironmentQuery(
    threadHandoffEnvironment.options({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const pull = useAtomCommand(threadHandoffEnvironment.pull, { reportFailure: false });
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const [cloudWorkspaceId, setCloudWorkspaceId] = useState<string | null>(null);
  const [cloudProjectId, setCloudProjectId] = useState<string | null>(null);
  const [cloudDialogState, setCloudDialogState] =
    useState<TrevizeCloudHandoff.CloudHandoffDialogState>(
      TrevizeCloudHandoff.INITIAL_CLOUD_HANDOFF_DIALOG_STATE,
    );
  const cloudCreating = cloudDialogState.status === "creating";
  const cloud = useCloudHandoffOption(threadRef);
  // Machines this one cannot reach, such as yours from a cloud sandbox, take the thread themselves.
  const pulls = useThreadPullOptions(threadRef.environmentId, targets.data?.options ?? [], true);
  const options = [
    ...(cloud === null ? [] : [cloud.option]),
    ...(targets.data?.options ?? []),
    ...pulls,
  ];
  const chosen = defaultHandoffTarget(options, picked);
  const toCloud = cloud !== null && chosen?.environmentId === cloud.option.environmentId;
  const toPuller = pulls.some((option) => option.environmentId === chosen?.environmentId);
  const needsProject = !toCloud && chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    threadRef,
    chosen?.environmentId,
    needsProject,
    false,
    chosen?.projectChoices,
  );
  const cloudDestination = toCloud
    ? TrevizeCloudHandoff.validateCloudHandoffDestination({
        workspaceId: cloudWorkspaceId,
        projectId: cloudProjectId,
        workspaces: cloud.workspaces,
        projects: cloud.projects,
      })
    : null;
  const cloudWorkspaceProjects =
    cloud !== null
      ? TrevizeCloudHandoff.projectsForCloudHandoffWorkspace(cloud.projects, cloudWorkspaceId)
      : [];

  // The move outlasts the dialog: the thread's own notice shows how it goes.
  const move = (projectId?: ProjectId) => {
    if (chosen === undefined) return;
    if (toCloud) {
      if (cloudCreating || !cloudDestination?.valid) return;
      setCloudDialogState((current) =>
        TrevizeCloudHandoff.reduceCloudHandoffDialogState(current, { type: "submit" }, m),
      );
      void continueThreadInCloud(
        {
          ...cloud.move,
          workspaceId: cloudDestination.workspace.id,
          projectId: cloudDestination.project.id,
        },
        {
          onAccepted: () => {
            setCloudDialogState((current) =>
              TrevizeCloudHandoff.reduceCloudHandoffDialogState(
                current,
                { type: "stage", stage: "starting" },
                m,
              ),
            );
            onClose();
          },
          onRejected: (error) => {
            setCloudDialogState((current) =>
              TrevizeCloudHandoff.reduceCloudHandoffDialogState(
                current,
                { type: "failed", error },
                m,
              ),
            );
          },
        },
      );
      return;
    }
    onClose();
    const moving =
      toPuller && projectId !== undefined
        ? pull({
            environmentId: chosen.environmentId,
            input: {
              environmentId: threadRef.environmentId,
              threadId: threadRef.threadId,
              projectId,
            },
          })
        : start({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              environmentId: chosen.environmentId,
              ...(projectId === undefined ? {} : { projectId }),
            },
          });
    void moving.then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not move the thread to ${{ machine: chosen.label }}`,
          ...(error instanceof Error ? { description: error.message } : {}),
        }),
      );
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Continue on another machine</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The thread moves with its conversation and its code, including commits you have not
              pushed and uncommitted changes. This copy becomes read-only.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {targets.data === null &&
          targets.error === null &&
          cloud === null &&
          pulls.length === 0 ? (
            <p className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="sm" />
              <T>Asking linked machines…</T>
            </p>
          ) : targets.data === null && cloud === null && pulls.length === 0 ? (
            <p role="alert" className="text-destructive text-sm">
              {targets.error}
            </p>
          ) : options.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {gt`This machine has no linked machines.`}{" "}
              <Link
                to="/settings/connections"
                className="underline"
                onClick={() => {
                  if (view !== window) void window.desktopBridge?.revealWindow();
                  onClose();
                }}
              >
                {gt`Link one in Settings`}
              </Link>
            </p>
          ) : (
            <RadioGroup
              aria-label={gt`Machine to continue on`}
              value={chosen?.environmentId ?? ""}
              onValueChange={(value) => {
                setPicked(value as EnvironmentId);
                setCloudDialogState((current) =>
                  TrevizeCloudHandoff.reduceCloudHandoffDialogState(
                    current,
                    { type: "destinationChanged" },
                    m,
                  ),
                );
              }}
            >
              {options.map((option) => (
                <label
                  key={option.environmentId}
                  className="flex items-start gap-2.5 text-sm has-data-disabled:text-muted-foreground"
                >
                  <Radio
                    className="mt-0.5"
                    value={option.environmentId}
                    disabled={option.reason !== null && !option.projectSelectionRequired}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      <EnvironmentMachineIcon
                        kind={
                          machines.get(option.environmentId) ??
                          (option.environmentId === cloud?.option.environmentId
                            ? "cloud"
                            : "server")
                        }
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">
                        <Var>{option.label}</Var>
                      </span>
                    </span>
                    {option.reason === null ? null : (
                      <span className="text-muted-foreground text-xs">{option.reason}</span>
                    )}
                    {cloud !== null &&
                    option.reason === null &&
                    option.environmentId === cloud.option.environmentId ? (
                      <span className="text-muted-foreground text-xs">
                        <T>
                          A new sandbox for <Var>{cloud.move.repository}</Var>
                        </T>
                      </span>
                    ) : null}
                    {cloud?.connectUrl && option.environmentId === cloud.option.environmentId ? (
                      <button
                        type="button"
                        className="w-fit text-xs underline"
                        onClick={() => openTrevizePage(cloud.connectUrl!)}
                      >
                        <T>Connect it in Trevize</T>
                      </button>
                    ) : null}
                  </span>
                </label>
              ))}
            </RadioGroup>
          )}
          {toCloud && cloud.option.reason === null ? (
            <div className="mt-4 flex flex-col gap-3 border-t border-border pt-3">
              <p className="text-xs text-muted-foreground">
                <T>
                  Choose the destination workspace and project before transferring this local thread
                  to Trevize Cloud.
                </T>
              </p>
              <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                <span>
                  <T>Destination workspace</T>
                </span>
                <select
                  aria-label={gt`Destination workspace`}
                  data-testid="cloud-handoff-workspace-select"
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                  disabled={cloudCreating}
                  value={cloudWorkspaceId ?? ""}
                  onChange={(event) => {
                    const nextWorkspaceId = event.target.value || null;
                    setCloudWorkspaceId(nextWorkspaceId);
                    setCloudProjectId(null);
                    setCloudDialogState((current) =>
                      TrevizeCloudHandoff.reduceCloudHandoffDialogState(
                        current,
                        { type: "destinationChanged" },
                        m,
                      ),
                    );
                  }}
                >
                  <option value="">{gt`Select a workspace…`}</option>
                  {cloud.workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                <span>
                  <T>Destination project</T>
                </span>
                <select
                  aria-label={gt`Destination project`}
                  data-testid="cloud-handoff-project-select"
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                  disabled={
                    cloudCreating ||
                    cloudWorkspaceId === null ||
                    cloudWorkspaceProjects.length === 0
                  }
                  value={cloudProjectId ?? ""}
                  onChange={(event) => {
                    setCloudProjectId(event.target.value || null);
                    setCloudDialogState((current) =>
                      TrevizeCloudHandoff.reduceCloudHandoffDialogState(
                        current,
                        { type: "destinationChanged" },
                        m,
                      ),
                    );
                  }}
                >
                  <option value="">
                    {cloudWorkspaceId === null
                      ? gt`Select a workspace first…`
                      : cloudWorkspaceProjects.length === 0
                        ? gt`No projects in this workspace`
                        : gt`Select a project…`}
                  </option>
                  {cloudWorkspaceProjects.map((cloudProject) => (
                    <option key={cloudProject.id} value={cloudProject.id}>
                      {cloudProject.name}
                    </option>
                  ))}
                </select>
              </label>
              {cloudDialogState.error !== null ? (
                <p
                  role="alert"
                  data-testid="cloud-handoff-error"
                  data-error-kind={cloudDialogState.error.kind}
                  className="text-xs text-destructive"
                >
                  {cloudDialogState.error.message}
                </p>
              ) : null}
            </div>
          ) : null}
          {project.picker}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (project.clone) project.clone(move);
              else move(project.projectId);
            }}
            disabled={
              cloudCreating ||
              chosen === undefined ||
              (toCloud && !cloudDestination?.valid) ||
              (needsProject && !project.projectId && !project.clone)
            }
          >
            {cloudCreating ? <Spinner size="xs" /> : null}
            {project.clone
              ? gt`Add project and move`
              : chosen === undefined
                ? gt`Move thread`
                : gt`Move to ${{ machine: chosen.label }}`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
