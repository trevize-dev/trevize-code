import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { useAtomValue } from "@effect/atom-react";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import type { EnvironmentId } from "@t3tools/contracts";
import { CloudIcon, PlusIcon, ScaleIcon } from "lucide-react";
import { Fragment, memo, useState } from "react";
import { T, useGT } from "gt-react";

import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { ADD_TO_MACHINE_LABEL_CLASS, type EnvironmentOption } from "./BranchToolbar.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { TrevizeCloudOfferItemContent } from "./TrevizeCloudOfferItemContent";
import type { LocalProjectCloudOffer } from "../trevize/cloudProjectActions";
import { ProjectPinButton } from "./ProjectPinButton";
import { useComposerMenuProps } from "./chat/composerEventScope";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectValue,
} from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { textDirection } from "~/textDirection";

interface BranchToolbarEnvironmentSelectorProps {
  autoEnvironmentLabel?: string | undefined;
  onAutoEnvironment?: (() => void) | undefined;
  envLocked: boolean;
  environmentId: EnvironmentId;
  availableEnvironments: readonly EnvironmentOption[];
  onEnvironmentChange?: (environmentId: EnvironmentId) => void;
  onAddToMachine?: (() => void) | undefined;
  /** Offers "Trevize Cloud" for a project the cloud does not have yet. */
  cloudOffer?: LocalProjectCloudOffer | null;
  /** Adds the project to Trevize Cloud and moves the draft there, or connects its repository. */
  onAddToCloud?: ((offer: LocalProjectCloudOffer) => void) | undefined;
  /**
   * Set while the draft starts a Trevize Cloud session instead of a thread on a machine (the
   * command palette's "New cloud agent"): picking a machine leaves it.
   */
  onLeaveCloudSession?: (() => void) | undefined;
}

// Action values cannot collide with server-minted environment IDs.
const AUTO_VALUE = "action:auto";
const ADD_MACHINE_VALUE = "action:add-machine";
const CLOUD_OFFER_VALUE = "action:trevize-cloud";
const CLOUD_SESSION_VALUE = "action:cloud-session";
const environmentValue = (id: EnvironmentId) => `env:${id}`;

export const BranchToolbarEnvironmentSelector = memo(function BranchToolbarEnvironmentSelector({
  autoEnvironmentLabel,
  onAutoEnvironment,
  envLocked,
  environmentId,
  availableEnvironments,
  onEnvironmentChange,
  onAddToMachine,
  cloudOffer = null,
  onAddToCloud,
  onLeaveCloudSession,
}: BranchToolbarEnvironmentSelectorProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const composerFloatingLayerProps = useComposerMenuProps();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "composer.host");
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const orderedEnvironments = useOrderWhileOpen(
    availableEnvironments,
    (env) => env.environmentId,
    open,
  );
  const activeEnvironment =
    availableEnvironments.find((env) => env.environmentId === environmentId) ?? null;
  const offeredCloud = onAddToCloud ? cloudOffer : null;
  const inCloudSession = onLeaveCloudSession !== undefined;

  const environmentItems = [
    ...(onAutoEnvironment
      ? [{ value: AUTO_VALUE, label: autoEnvironmentLabel ?? gt`Auto balance` }]
      : []),
    ...orderedEnvironments.map((env) => ({
      value: environmentValue(env.environmentId),
      label: env.label,
    })),
    ...(offeredCloud ? [{ value: CLOUD_OFFER_VALUE, label: gt`Trevize Cloud` }] : []),
    ...(inCloudSession ? [{ value: CLOUD_SESSION_VALUE, label: gt`Cloud` }] : []),
    ...(onAddToMachine ? [{ value: ADD_MACHINE_VALUE, label: gt`Add to another machine` }] : []),
  ];

  // Match the xs control's height and padding: the composer strip has no min-height,
  // and its glass seam assumes that height even when this label is the only control.
  if (
    envLocked ||
    (onEnvironmentChange === undefined &&
      onAddToMachine === undefined &&
      offeredCloud === null &&
      !inCloudSession)
  ) {
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 border border-transparent px-1.75 font-normal text-muted-foreground/70 text-sm sm:h-6 sm:text-xs"
        data-composer-context-control
      >
        <EnvironmentOptionIcon environment={activeEnvironment} />
        <ComposerContextLabel>
          <span dir={activeEnvironment ? textDirection(activeEnvironment.label) : undefined}>
            {activeEnvironment?.label ?? gt`Run on`}
          </span>
        </ComposerContextLabel>
      </span>
    );
    return (
      <SharedTooltipTrigger render={lockedRow} label={activeEnvironment?.label ?? gt`Run on`} />
    );
  }

  const triggerLabel = autoEnvironmentLabel ?? activeEnvironment?.label;
  return (
    <Select
      modal={false}
      open={open}
      onOpenChange={setOpen}
      value={
        inCloudSession
          ? CLOUD_SESSION_VALUE
          : autoEnvironmentLabel
            ? AUTO_VALUE
            : environmentValue(environmentId)
      }
      onValueChange={(value) => {
        if (value === ADD_MACHINE_VALUE) {
          onAddToMachine?.();
        } else if (value === CLOUD_OFFER_VALUE) {
          if (offeredCloud) onAddToCloud?.(offeredCloud);
        } else if (value !== CLOUD_SESSION_VALUE) {
          onLeaveCloudSession?.();
          if (value === AUTO_VALUE) {
            onAutoEnvironment?.();
          } else if (value?.startsWith("env:") && value.slice(4) !== environmentId) {
            onEnvironmentChange?.(value.slice(4) as EnvironmentId);
          }
        }
      }}
      items={environmentItems}
    >
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 max-w-full"
            aria-label={gt`Run on`}
            data-composer-shortcut="composer.host"
            data-composer-context-control
          />
        }
        label={
          <>
            {inCloudSession
              ? gt`Cloud`
              : (autoEnvironmentLabel ?? activeEnvironment?.label ?? gt`Run on`)}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {inCloudSession ? (
          <CloudIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : autoEnvironmentLabel ? (
          <ScaleIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : (
          <EnvironmentOptionIcon environment={activeEnvironment} />
        )}
        <ComposerContextLabel>
          <span dir={triggerLabel ? textDirection(triggerLabel) : undefined}>
            <SelectValue />
          </span>
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (env) => env.environmentId,
            (env) => setEnvironmentPinned(env.environmentId, !env.pinned),
          )
        }
        {...composerFloatingLayerProps}
      >
        <SelectGroup>
          <SelectGroupLabel>
            <T>Run on</T>
          </SelectGroupLabel>
          {onAutoEnvironment && (
            <SelectItem
              value={AUTO_VALUE}
              onClick={() => {
                if (autoEnvironmentLabel) onAutoEnvironment?.();
              }}
            >
              <span className="inline-flex items-center gap-1.5">
                <ScaleIcon className="size-3" aria-hidden="true" />
                {autoEnvironmentLabel ?? gt`Auto balance`}
              </span>
            </SelectItem>
          )}
          {orderedEnvironments.map((env, index) => {
            const showPinnedBreak = isPinnedSectionBoundary(
              orderedEnvironments,
              index,
              (candidate) => candidate.pinned === true,
            );
            return (
              <Fragment key={env.environmentId}>
                {showPinnedBreak ? <SelectSeparator /> : null}
                <SelectItem
                  value={environmentValue(env.environmentId)}
                  data-pin-item-id={env.environmentId}
                  disabled={
                    onEnvironmentChange === undefined && env.environmentId !== environmentId
                  }
                >
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <EnvironmentOptionIcon environment={env} />
                    <span className="min-w-0 flex-1 truncate" dir={textDirection(env.label)}>
                      {env.label}
                    </span>
                    <ProjectPinButton
                      name={env.label}
                      pinned={env.pinned === true}
                      shortcutLabel={pinShortcutLabel}
                      onToggle={() => setEnvironmentPinned(env.environmentId, !env.pinned)}
                    />
                  </span>
                </SelectItem>
              </Fragment>
            );
          })}
          {offeredCloud ? (
            <SelectItem value={CLOUD_OFFER_VALUE}>
              <TrevizeCloudOfferItemContent offer={offeredCloud} />
            </SelectItem>
          ) : null}
          {onAddToMachine ? (
            <SelectItem value={ADD_MACHINE_VALUE}>
              <span className={ADD_TO_MACHINE_LABEL_CLASS}>
                <PlusIcon aria-hidden="true" className="size-3" />
                <T>Add to another machine</T>
              </span>
            </SelectItem>
          ) : null}
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
});

/** A cloud sandbox shows as the cloud, not as the kind of server it runs on. */
export function EnvironmentOptionIcon({
  environment,
}: {
  environment: Pick<EnvironmentOption, "machine" | "cloud"> | null;
}) {
  return environment?.cloud ? (
    <CloudIcon className="size-3 shrink-0" aria-hidden="true" />
  ) : (
    <EnvironmentMachineIcon kind={environment?.machine ?? "server"} className="size-3 shrink-0" />
  );
}
