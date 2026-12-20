import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import { useNavigate } from "@tanstack/react-router";
import { getMessages, msg, T, useGT, useMessages } from "gt-react";
import { ArchiveIcon } from "lucide-react";
import { lazy, Suspense, useId, useState, type ReactNode } from "react";
import { create } from "zustand";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "~/components/ui/number-field";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { requestConfirmDialog } from "~/confirmDialog";
import { useAtomCommand } from "~/state/use-atom-command";
import * as Trevize from "./commands";
import { SpaceVisibilityToggle } from "./SpaceMembersDialog";
import { useSpaces, type Space } from "./Spaces";

// The host mounts with the app; the picker brings Lucide's whole icon index.
const SpaceIconPicker = lazy(() =>
  import("./SpaceIconPicker").then((module) => ({ default: module.SpaceIconPicker })),
);

/** Opens a space's settings from anywhere (space menu, command palette). */
const useSpaceSettingsDialogStore = create<{
  readonly spaceId: string | null;
  readonly setSpaceId: (spaceId: string | null) => void;
}>((set) => ({ spaceId: null, setSpaceId: (spaceId) => set({ spaceId }) }));

export function openSpaceSettings(spaceId: string) {
  useSpaceSettingsDialogStore.getState().setSpaceId(spaceId);
}

function reportFailure(title: string, error: unknown) {
  void getMessages().then((m) =>
    toastManager.add({
      type: "error",
      title,
      description: error instanceof Error ? error.message : m(msg("Trevize did not answer.")),
    }),
  );
}

/** Asks, archives the space and leaves its page. Resolves to whether it was archived. */
export function useArchiveSpace(): (space: Pick<Space, "id" | "name">) => Promise<boolean> {
  const m = useMessages();
  const navigate = useNavigate();
  const archive = useAtomCommand(Trevize.archiveSpace, { reportFailure: false });
  return async (space) => {
    const message = m(
      msg`Archive "${{ name: space.name }}"?
Its orchestrator and agents stop showing here. Trevize keeps their history.`,
    );
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return false;
    const result = await archive(space.id);
    if (result._tag === "Success") {
      await navigate({ to: "/" });
      return true;
    }
    if (!isAtomCommandInterrupted(result)) {
      reportFailure(m(msg("Could not archive space")), squashAtomCommandFailure(result));
    }
    return false;
  };
}

/** Mounted once in the chat layout; opened through `openSpaceSettings`. */
export function SpaceSettingsDialogHost() {
  const spaceId = useSpaceSettingsDialogStore((state) => state.spaceId);
  const setSpaceId = useSpaceSettingsDialogStore((state) => state.setSpaceId);
  const { spaces } = useSpaces();
  const space = spaceId === null ? null : spaces.find((candidate) => candidate.id === spaceId);
  if (!space) return null;
  return <SpaceSettingsDialog key={space.id} space={space} onClose={() => setSpaceId(null)} />;
}

function Row(props: {
  readonly label: string;
  readonly htmlFor?: string;
  readonly description?: ReactNode;
  readonly control: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={props.htmlFor}>{props.label}</Label>
        {props.description ? (
          <p className="text-xs text-muted-foreground">{props.description}</p>
        ) : null}
      </div>
      <div className="shrink-0 sm:w-64">{props.control}</div>
    </div>
  );
}

function SpaceSettingsDialog(props: { readonly space: Space; readonly onClose: () => void }) {
  const m = useMessages();
  const { space, onClose } = props;
  const gt = useGT();
  const update = useAtomCommand(Trevize.updateSpace, { reportFailure: false });
  const archiveSpace = useArchiveSpace();
  const [draft, setDraft] = useState(() => TrevizeSpaces.spaceSettingsDraft(space));
  const [saving, setSaving] = useState(false);
  const nameId = useId();
  const instructionsId = useId();
  const canEdit = TrevizeSpaces.canOperateSpace(space);
  const canManage = TrevizeSpaces.canManageSpace(space);
  const patch = TrevizeSpaces.spaceSettingsPatch(space, draft);
  const canSave = canEdit && patch !== null && draft.name.trim().length > 0 && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const result = await update({ spaceId: space.id, patch });
    setSaving(false);
    if (result._tag === "Success") {
      onClose();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    reportFailure(m(msg("Could not save space settings")), squashAtomCommandFailure(result));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Space settings</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-6"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving || !canEdit} className="space-y-6">
              {canEdit ? null : (
                <p className="text-sm text-muted-foreground">
                  <T>You're a viewer in this space, so its settings are read-only.</T>
                </p>
              )}
              <Row
                label={gt`Name and icon`}
                htmlFor={nameId}
                control={
                  <div className="flex items-center gap-2">
                    <Suspense fallback={<div className="size-9 shrink-0 sm:size-8" />}>
                      <SpaceIconPicker
                        space={{ id: space.id, name: draft.name.trim() || space.name }}
                        value={{ icon: draft.icon, color: draft.color }}
                        disabled={saving}
                        onChange={(value) => setDraft((current) => ({ ...current, ...value }))}
                      />
                    </Suspense>
                    <Input
                      id={nameId}
                      autoFocus
                      aria-invalid={draft.name.trim().length === 0}
                      value={draft.name}
                      onChange={(event) => {
                        const name = event.currentTarget.value;
                        setDraft((current) => ({ ...current, name }));
                      }}
                    />
                  </div>
                }
              />

              <div className="flex flex-col gap-1.5">
                <Label htmlFor={instructionsId}>
                  <T>Instructions</T>
                </Label>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Saved as <code>/shared/SPACE.md</code>, which every agent in the space reads.
                    Sandboxes pick up changes when they next start.
                  </T>
                </p>
                <Textarea
                  id={instructionsId}
                  className="min-h-32"
                  placeholder={gt`Conventions, constraints and goals for this space.`}
                  value={draft.instructions}
                  onChange={(event) => {
                    const instructions = event.currentTarget.value;
                    setDraft((current) => ({ ...current, instructions }));
                  }}
                />
              </div>

              <Row
                label={gt`Max parallel sandboxes`}
                description={gt`1–32. Lowering it only blocks new sandboxes.`}
                control={
                  <NumberField
                    min={1}
                    max={TrevizeSpaces.MAX_SPACE_ENVIRONMENTS}
                    value={draft.maxEnvironments}
                    onValueChange={(value) =>
                      setDraft((current) => ({
                        ...current,
                        maxEnvironments: Math.min(
                          TrevizeSpaces.MAX_SPACE_ENVIRONMENTS,
                          Math.max(1, Math.round(value ?? 1)),
                        ),
                      }))
                    }
                    aria-label={gt`Max parallel sandboxes`}
                  >
                    <NumberFieldGroup>
                      <NumberFieldDecrement aria-label={gt`Fewer sandboxes`} />
                      <NumberFieldInput />
                      <NumberFieldIncrement aria-label={gt`More sandboxes`} />
                    </NumberFieldGroup>
                  </NumberField>
                }
              />

              {TrevizeSpaces.spaceHasMembers(space) ? (
                <Row
                  label={gt`Who can see it`}
                  description={
                    canManage
                      ? gt`Workspace members outside the space can't see or join it when it's members only.`
                      : gt`Only owners can change who sees the space.`
                  }
                  control={
                    <SpaceVisibilityToggle
                      value={draft.visibility}
                      disabled={saving || !canManage}
                      onChange={(visibility) => setDraft((current) => ({ ...current, visibility }))}
                    />
                  }
                />
              ) : null}
            </fieldset>
            {/* Lets Enter in the name field save. */}
            <button type="submit" hidden />
          </form>

          {canManage ? (
            <div className="mt-6 flex items-center justify-between gap-6 border-t border-border pt-6">
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-medium">
                  <T>Archive space</T>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Hides the space and stops its sandboxes. Trevize keeps its history and{" "}
                    <code>/shared</code> files.
                  </T>
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  void archiveSpace(space).then((archived) => {
                    if (archived) onClose();
                  });
                }}
              >
                <ArchiveIcon />
                <T>Archive</T>
              </Button>
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
            <T>Cancel</T>
          </DialogClose>
          <Button size="sm" disabled={!canSave} onClick={() => void save()}>
            {saving ? <Spinner size="sm" /> : null}
            <T>Save</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
