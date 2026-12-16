import { msg, useGT, useMessages } from "gt-react";

import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { getActiveAppExtension } from "../../appExtension/activeExtension";
import {
  findWorkspaceSettingsPage,
  parseWorkspaceSettingsPath,
} from "../../appExtension/settingsPages";
import { useWorkView } from "../../trevize/workView";
import { SETTINGS_SECTION_LABELS } from "./settingsSearch";

const SETTINGS_LABEL = msg("Settings");

const SETTINGS_BREADCRUMB_LABELS: Readonly<Record<string, string>> = {
  ...SETTINGS_SECTION_LABELS,
  "/settings/diagnostics": msg("Diagnostics"),
  "/settings/open-source-licenses": msg("Open source licenses"),
};

function settingsBreadcrumbLabel(pathname: string): string | null {
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  return SETTINGS_BREADCRUMB_LABELS[normalizedPathname] ?? null;
}

export function SettingsBreadcrumb({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const { workspaces } = useWorkView();
  const workspacePath = parseWorkspaceSettingsPath(pathname);
  const workspacePage =
    workspacePath && findWorkspaceSettingsPage(getActiveAppExtension(), workspacePath.pageId);
  const workspace = workspaces.find(({ slug }) => slug === workspacePath?.workspaceSlug);
  const sectionLabel = settingsBreadcrumbLabel(pathname);
  const currentLabel = workspacePage?.label ?? m(sectionLabel ?? SETTINGS_LABEL);

  return (
    <WorkspaceBreadcrumb ariaLabel={gt`Settings breadcrumb`}>
      {sectionLabel || workspacePage ? (
        <>
          <WorkspaceBreadcrumbItem>{m(SETTINGS_LABEL)}</WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
        </>
      ) : null}
      {workspacePage && workspace ? (
        <>
          <WorkspaceBreadcrumbItem className="truncate">{workspace.name}</WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
        </>
      ) : null}
      <WorkspaceBreadcrumbItem current className="truncate">
        {currentLabel}
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}
