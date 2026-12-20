import { msg, useGT, useMessages } from "gt-react";
import { Fragment } from "react";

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
import { useSettingsBreadcrumbTrailStore } from "../../appExtension/settingsBreadcrumbTrail";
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
  const subTrail = useSettingsBreadcrumbTrailStore((state) => state.items);
  const workspacePath = parseWorkspaceSettingsPath(pathname);
  const workspacePage =
    workspacePath && findWorkspaceSettingsPage(getActiveAppExtension(), workspacePath.pageId);
  const workspace = workspaces.find(({ slug }) => slug === workspacePath?.workspaceSlug);
  const sectionLabel = settingsBreadcrumbLabel(pathname);
  const currentLabel = workspacePage?.label ?? m(sectionLabel ?? SETTINGS_LABEL);
  const activeSubTrail = workspacePage ? subTrail : [];
  const hasSubTrail = activeSubTrail.length > 0;
  const firstBack = activeSubTrail[0]?.onBack;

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
      <WorkspaceBreadcrumbItem current={!hasSubTrail} className="truncate">
        {hasSubTrail && firstBack ? (
          <button
            type="button"
            onClick={firstBack}
            className="truncate text-muted-foreground transition-colors hover:text-foreground"
          >
            {currentLabel}
          </button>
        ) : (
          currentLabel
        )}
      </WorkspaceBreadcrumbItem>
      {activeSubTrail.map((item, index) => {
        const isLast = index === activeSubTrail.length - 1;
        return (
          <Fragment key={item.label}>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current={isLast} className="truncate">
              {item.label}
            </WorkspaceBreadcrumbItem>
          </Fragment>
        );
      })}
    </WorkspaceBreadcrumb>
  );
}
