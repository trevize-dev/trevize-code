import { useEffect, useState } from "react";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { TrevizeWorkspaceIsolation, type TrevizeApi } from "@t3tools/client-runtime/trevize";
import { msg, T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";

import { CloudProjectExtensionSettingsLinks } from "../../appExtension/hostContext";
import { m } from "../../i18n/messages";
import { useAtomCommand } from "../../state/use-atom-command";
import * as Trevize from "../../trevize/commands";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  addableCloudProjectRepositories,
  cloudProjectRepositoryLabel,
  withAddedCloudProjectRepositories,
  withoutCloudProjectRepository,
} from "./CloudProjectRepositoriesSettings.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type Loaded = {
  readonly project: TrevizeApi.TrevizeProject;
  readonly workspace: TrevizeApi.TrevizeWorkspace | null;
  readonly workspaceRepositories: ReadonlyArray<TrevizeApi.TrevizeRepository>;
};

function failureMessage(result: AtomCommandResult<unknown, unknown>, fallback: string): string {
  if (result._tag !== "Failure") return fallback;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * A Trevize Cloud project's repositories live in Trevize, not in folders on a
 * machine: each new thread starts in its own sandbox with these repositories.
 */
export function CloudProjectRepositoriesSettings({ projectId }: { readonly projectId: string }) {
  const gt = useGT();
  const loadCloudProject = useAtomCommand(Trevize.loadCloudProject, {
    reportFailure: false,
  });
  const updateRepositories = useAtomCommand(Trevize.updateCloudProjectRepositories, {
    reportFailure: false,
  });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accessRemoved, setAccessRemoved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the project and its workspace's repositories from Trevize
  useEffect(() => {
    let active = true;
    void loadCloudProject(projectId).then((result) => {
      if (!active || isAtomCommandInterrupted(result)) return;
      if (result._tag === "Success") {
        setLoaded(result.value);
        setLoadError(null);
        setAccessRemoved(false);
      } else {
        const failure = squashAtomCommandFailure(result);
        setLoaded(null);
        setAccessRemoved(TrevizeWorkspaceIsolation.isWorkspaceAccessRevokedError(failure));
        setLoadError(failureMessage(result, m(msg("Could not load the project from Trevize."))));
      }
    });
    return () => {
      active = false;
    };
  }, [loadCloudProject, projectId]);

  const save = async (
    repositories: ReadonlyArray<TrevizeApi.TrevizeProjectRepository>,
    failureTitle: string,
  ): Promise<boolean> => {
    if (loaded === null) return false;
    setSaving(true);
    const result = await updateRepositories({
      projectId,
      workspaceId: loaded.project.workspaceId,
      repositories,
    });
    setSaving(false);
    if (result._tag === "Success") {
      setLoaded((current) => (current ? { ...current, project: result.value } : current));
      return true;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      if (TrevizeWorkspaceIsolation.isWorkspaceAccessRevokedError(failure)) {
        setLoaded(null);
        setAccessRemoved(true);
        setLoadError(failureMessage(result, m(msg("Access to this workspace was removed."))));
      }
      toastManager.add({
        type: "error",
        title: failureTitle,
        description: failureMessage(result, m(msg("Trevize did not complete the request."))),
      });
    }
    return false;
  };

  const repositories = loaded?.project.repositories ?? [];
  const addable = loaded
    ? addableCloudProjectRepositories(loaded.project.repositories, loaded.workspaceRepositories)
    : [];

  return (
    <SettingsSection
      title={gt`Repositories`}
      description={gt`Each new thread in this project starts in its own Trevize sandbox with these repositories.`}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={loaded === null || saving || addable.length === 0}
          onClick={() => setAddOpen(true)}
        >
          <PlusIcon />
          <T>Add repository</T>
        </Button>
      }
    >
      {loaded === null ? (
        <p className="flex items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground sm:px-4">
          {accessRemoved ? (
            <span>
              <T>Access removed.</T> {loadError}
            </span>
          ) : (
            (loadError ?? (
              <>
                <Spinner size="sm" />
                <T>Loading repositories…</T>
              </>
            ))
          )}
        </p>
      ) : (
        repositories.map((repository) => {
          const label = cloudProjectRepositoryLabel(repository);
          return (
            <SettingsRow
              key={repository.repositoryId}
              title={label}
              {...(repository.folder ? { description: repository.folder } : {})}
              control={
                <Button
                  size="sm"
                  variant="outline"
                  disabled={saving || repositories.length <= 1}
                  aria-label={gt`Remove ${{ repository: label }}`}
                  onClick={() =>
                    void save(
                      withoutCloudProjectRepository(repositories, repository.repositoryId),
                      gt`Could not remove ${{ repository: label }}`,
                    )
                  }
                >
                  {gt({
                    context: "verb, removes a repository from a project",
                  })`Remove`}
                </Button>
              }
            />
          );
        })
      )}
      {loaded !== null && repositories.length <= 1 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          <T>A project needs at least one repository.</T>
        </p>
      ) : null}
      {loaded !== null && loaded.workspace !== null ? (
        <CloudProjectExtensionSettingsLinks
          project={{
            workspaceId: loaded.workspace.id,
            workspaceSlug: loaded.workspace.slug,
            workspaceName: loaded.workspace.name,
            projectId: loaded.project.id,
            projectName: loaded.project.name,
          }}
        />
      ) : null}
      {addOpen && loaded !== null ? (
        <AddCloudRepositoriesDialog
          addable={addable}
          saving={saving}
          onClose={() => setAddOpen(false)}
          onAdd={async (fullNames) => {
            const added = await save(
              withAddedCloudProjectRepositories(repositories, fullNames),
              gt`Could not add repositories`,
            );
            if (added) setAddOpen(false);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}

function AddCloudRepositoriesDialog(props: {
  readonly addable: ReadonlyArray<TrevizeApi.TrevizeRepository>;
  readonly saving: boolean;
  readonly onClose: () => void;
  readonly onAdd: (fullNames: ReadonlyArray<string>) => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Add repositories</T>
          </DialogTitle>
          <DialogDescription>
            <T>Repositories this workspace's GitHub connection can reach.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-2">
            {props.addable.map((repository) => (
              <label key={repository.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={selected.has(repository.fullName)}
                  onCheckedChange={(checked) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (checked) next.add(repository.fullName);
                      else next.delete(repository.fullName);
                      return next;
                    })
                  }
                />
                <span className="truncate">{repository.fullName}</span>
              </label>
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={props.saving || selected.size === 0}
            onClick={() => props.onAdd([...selected])}
          >
            {props.saving ? <Spinner size="sm" /> : null}
            <T context="adds the selected repositories">Add</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
