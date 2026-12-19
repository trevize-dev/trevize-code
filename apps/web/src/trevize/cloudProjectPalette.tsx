import { useState } from "react";

import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { TrevizeCloudProjects, TrevizeSpaces } from "@t3tools/client-runtime/trevize";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FolderPlusIcon, SettingsIcon } from "lucide-react";

import {
  ADDON_ICON_CLASS,
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteView,
} from "../components/CommandPalette.logic";
import { Checkbox } from "../components/ui/checkbox";
import { sourceControlIcon } from "../sourceControlPresentation";
import { useEnvironmentQuery } from "../state/query";
import { openTrevizePage, useTrevizeClientSettings } from "./cloudSessions";
import { cloudProjectSourcesAtom } from "./commands";

/** Starts the first group's value of the view that combines repositories into one project. */
export const CLOUD_COMBINE_GROUP_PREFIX = "cloud-combine:";

type Groups = CommandPaletteView["groups"];

// Trevize connects GitHub repositories only.
const GitHubIcon = sourceControlIcon(sourceControlClients.get("github"));

const sameName = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/**
 * The command palette's views for adding a Trevize Cloud project. A cloud project is made from
 * the repositories a workspace has connected: one of them, or several in one project.
 */
export function useCloudProjectPalette(input: {
  /** Whether one of these views is open; the listing loads only then. */
  readonly shown: boolean;
  readonly setQuery: (query: string) => void;
  readonly pushView: (view: CommandPaletteView) => void;
  /** Adds the project of these repositories, or opens the one the workspace already has. */
  readonly addProject: (project: {
    readonly workspaceId: string;
    readonly repositories: ReadonlyArray<string>;
  }) => Promise<void>;
}): {
  readonly sourceGroups: (environmentId: EnvironmentId) => Groups;
  /** The combining view for the workspace `marker` names, rebuilt as repositories are ticked. */
  readonly combineGroups: (marker: string) => Groups;
} {
  const gt = useGT();
  const sources = useEnvironmentQuery(input.shown ? cloudProjectSourcesAtom : null);
  const settings = useTrevizeClientSettings();
  const [combined, setCombined] = useState<ReadonlyArray<string>>([]);
  const githubIcon = <GitHubIcon className={ITEM_ICON_CLASS} />;

  /** Stands in for the repositories while they load, and retries a listing that failed. */
  const statusItem = (value: string): CommandPaletteActionItem =>
    sources.data === null && sources.error === null
      ? {
          kind: "action",
          value: `${value}:loading`,
          searchTerms: [],
          title: gt`Loading repositories…`,
          icon: githubIcon,
          disabled: true,
          run: async () => {},
        }
      : {
          kind: "action",
          value: `${value}:retry`,
          searchTerms: ["retry", "repositories"],
          title: gt`Could not load repositories`,
          description: sources.error ?? gt`Try again`,
          icon: githubIcon,
          keepOpen: true,
          run: async () => {
            sources.refresh();
          },
        };

  const combineGroups = (marker: string): Groups => {
    const workspaceId = marker.slice(CLOUD_COMBINE_GROUP_PREFIX.length);
    const source = sources.data?.find((candidate) => candidate.workspace.id === workspaceId);
    if (source === undefined || source.repositories === null) {
      return [
        {
          value: marker,
          label: gt`Repositories`,
          items: [statusItem(`action:add-project:${marker}`)],
        },
      ];
    }
    const repositories = source.repositories.toSorted((left, right) =>
      left.fullName.localeCompare(right.fullName),
    );
    // A repository disconnected since it was ticked is no longer part of the choice.
    const chosen = combined.filter((name) =>
      repositories.some((repository) => sameName(repository.fullName, name)),
    );
    const existing = TrevizeCloudProjects.findCloudProject(source.projects, chosen);
    return [
      {
        value: marker,
        label: gt`Project`,
        items: [
          {
            kind: "action",
            value: `action:add-project:${marker}:create`,
            searchTerms: ["create", "project"],
            title:
              chosen.length < 2
                ? gt`Choose two or more repositories`
                : existing === null
                  ? gt`Create project`
                  : gt`Open project`,
            ...(chosen.length === 0
              ? {}
              : {
                  description:
                    chosen.length >= 2 && existing !== null
                      ? gt`${{ project: existing.name }} already has these repositories`
                      : chosen.join(", "),
                }),
            icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
            keepOpen: true,
            ...(chosen.length < 2 ? { disabled: true } : {}),
            run: () => input.addProject({ workspaceId, repositories: chosen }),
          },
        ],
      },
      {
        value: `${marker}:repositories`,
        label: gt`Repositories`,
        items: repositories.map((repository): CommandPaletteActionItem => {
          const checked = chosen.some((name) => sameName(name, repository.fullName));
          return {
            kind: "action",
            value: `action:add-project:${marker}:${repository.fullName}`,
            searchTerms: [repository.fullName, "repository", "github"],
            title: repository.fullName,
            icon: githubIcon,
            titleTrailingContent: (
              <span className="pointer-events-none ms-auto flex">
                <Checkbox checked={checked} tabIndex={-1} aria-hidden />
              </span>
            ),
            keepOpen: true,
            checked,
            run: async () => {
              setCombined(
                checked
                  ? chosen.filter((name) => !sameName(name, repository.fullName))
                  : [...chosen, repository.fullName],
              );
              // The next repository is found by typing its name, as this one was.
              input.setQuery("");
            },
          };
        }),
      },
    ];
  };

  const sourceGroups = (environmentId: EnvironmentId): Groups => {
    // The first group's value marks the view, so it is rebuilt as the listing loads.
    const sourcesValue = `sources:${environmentId}`;
    if (sources.data === null) {
      return [
        {
          value: sourcesValue,
          label: gt`Repositories`,
          items: [statusItem(`action:add-project:${environmentId}`)],
        },
      ];
    }
    const choices = TrevizeCloudProjects.cloudProjectChoices(sources.data);
    if (choices.length === 0) {
      return [
        {
          value: sourcesValue,
          label: gt`Repositories`,
          items: [
            {
              kind: "action",
              value: `action:add-project:${environmentId}:no-workspace`,
              searchTerms: [],
              title: gt`No Trevize workspace`,
              description: gt`Join or create a workspace to add cloud projects`,
              icon: githubIcon,
              disabled: true,
              run: async () => {},
            },
          ],
        },
      ];
    }
    return choices.map(({ workspace, repositories }, index) => ({
      value: index === 0 ? sourcesValue : `${sourcesValue}:${workspace.id}`,
      label: choices.length > 1 ? workspace.name : gt`Repositories`,
      items: [
        ...(repositories ?? []).map((repository): CommandPaletteActionItem => ({
          kind: "action",
          value: `action:add-project:${environmentId}:${workspace.id}:${repository.fullName}`,
          searchTerms: [repository.fullName, workspace.name, "repository", "github"],
          title: repository.fullName,
          ...(repository.projectId === null ? {} : { description: gt`Already a project` }),
          icon: githubIcon,
          keepOpen: true,
          run: () =>
            input.addProject({
              workspaceId: workspace.id,
              repositories: [repository.fullName],
            }),
        })),
        ...(repositories !== null && repositories.length > 1
          ? [
              {
                kind: "action" as const,
                value: `action:add-project:${environmentId}:${workspace.id}:combine`,
                searchTerms: [workspace.name, "several", "multiple", "combine", "repositories"],
                title: gt`Several repositories in one project`,
                description: gt`Agents get a checkout of each`,
                icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
                keepOpen: true,
                run: async () => {
                  const marker = `${CLOUD_COMBINE_GROUP_PREFIX}${workspace.id}`;
                  setCombined([]);
                  input.pushView({
                    addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
                    groups: [{ value: marker, label: gt`Project`, items: [] }],
                  });
                },
              },
            ]
          : []),
        ...(repositories === null
          ? [statusItem(`action:add-project:${environmentId}:${workspace.id}`)]
          : []),
        {
          kind: "action" as const,
          value: `action:add-project:${environmentId}:${workspace.id}:connect`,
          searchTerms: [workspace.name, "connect", "repository", "github", "install"],
          title: gt`Connect another repository`,
          description: gt`Opens the GitHub settings of ${{ workspace: workspace.name }}`,
          icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            openTrevizePage(TrevizeSpaces.connectRepositoriesUrl(settings.baseUrl, workspace.slug));
          },
        },
      ],
    }));
  };

  return { sourceGroups, combineGroups };
}
