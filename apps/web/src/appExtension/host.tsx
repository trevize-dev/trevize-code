import { Link, useNavigate } from "@tanstack/react-router";
import { T } from "gt-react";
import { MoreHorizontalIcon } from "lucide-react";
import { Suspense } from "react";

import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { readLocalApi } from "../localApi";
import { setWorkView, workspaceView } from "../trevize/workView";
import { getActiveAppExtension } from "./activeExtension";
import { setSettingsBreadcrumbSubTrail } from "./settingsBreadcrumbTrail";
import type {
  AppExtension,
  AppHostContext,
  AppHostDialogProps,
  AppHostMenuProps,
  AppHostSelectProps,
  AppHostSettingsUI,
  AppHostSwitchProps,
} from "./types";

function openExternalUrl(url: string): void {
  const localApi = readLocalApi();
  if (localApi) {
    void localApi.shell.openExternal(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function HostSwitch({ checked, onCheckedChange, disabled, ariaLabel, size }: AppHostSwitchProps) {
  return (
    <Switch
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
      {...(size !== undefined ? { size } : {})}
    />
  );
}

function HostSelect({
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  ariaLabel,
  className,
}: AppHostSelectProps) {
  const selectedLabel = options.find((option) => option.value === value)?.label;
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
      disabled={disabled}
    >
      <SelectTrigger aria-label={ariaLabel} size="sm" className={className}>
        <SelectValue placeholder={placeholder}>{selectedLabel ?? placeholder ?? value}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function HostDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
}: AppHostDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {children ? <DialogPanel>{children}</DialogPanel> : null}
        {footer ? <DialogFooter>{footer}</DialogFooter> : null}
      </DialogPopup>
    </Dialog>
  );
}

function HostMenu({ ariaLabel, items, trigger }: AppHostMenuProps) {
  return (
    <Menu>
      <MenuTrigger
        render={
          trigger ? (
            <span className="inline-flex">{trigger}</span>
          ) : (
            <Button variant="ghost-muted" size="icon-sm" aria-label={ariaLabel}>
              <MoreHorizontalIcon className="size-4" />
            </Button>
          )
        }
      />
      <MenuPopup align="end">
        {items.map((item) => (
          <MenuItem
            key={item.label}
            variant={item.destructive ? "destructive" : "default"}
            disabled={item.disabled}
            onClick={item.onSelect}
          >
            {item.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function HostInput({ size: _nativeSize, ...props }: React.ComponentPropsWithoutRef<"input">) {
  return <Input nativeInput size="sm" {...props} />;
}

function HostTextarea(props: React.ComponentPropsWithoutRef<"textarea">) {
  return <Textarea size="sm" {...props} />;
}

const HOST_SETTINGS_UI: AppHostSettingsUI = {
  SettingsPageContainer,
  SettingsSection,
  SettingsRow,
  Button,
  Badge,
  Input: HostInput,
  Textarea: HostTextarea,
  Switch: HostSwitch,
  Select: HostSelect,
  Dialog: HostDialog,
  Menu: HostMenu,
};

function showHostToast(type: "success" | "error" | "info", title: string, description?: string) {
  void import("../components/ui/toast").then(({ toastManager }) => {
    toastManager.add({
      type,
      title,
      ...(description ? { description } : {}),
    });
  });
}

const HOST_TOAST = {
  success: (title: string, description?: string) => showHostToast("success", title, description),
  error: (title: string, description?: string) => showHostToast("error", title, description),
  info: (title: string, description?: string) => showHostToast("info", title, description),
};

/** The host context Code passes to every component an extension contributes. */
export function useAppHost(): AppHostContext {
  const navigate = useNavigate();
  return {
    navigation: {
      openHome: (options) => navigate({ to: "/", replace: options?.replace ?? false }),
      openWorkspace: (workspaceId, options) => {
        setWorkView(workspaceView(workspaceId));
        return navigate({ to: "/", replace: options?.replace ?? false });
      },
      openThread: (ref, options) =>
        navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: ref.environmentId, threadId: ref.threadId },
          replace: options?.replace ?? false,
        }),
      openSettings: (path, options) => navigate({ href: path, replace: options?.replace ?? false }),
    },
    toast: HOST_TOAST,
    openExternal: openExternalUrl,
    setBreadcrumbSubTrail: setSettingsBreadcrumbSubTrail,
    ui: HOST_SETTINGS_UI,
  };
}

/** Hands a `/workspace` link to the extension, or says that this build cannot open it. */
export function AppExtensionWorkspaceRouteView({
  extension = getActiveAppExtension(),
  workspace,
  splat,
}: {
  readonly extension?: AppExtension;
  readonly workspace: string | null;
  readonly splat: string;
}) {
  const host = useAppHost();
  const WorkspaceRoute = extension.WorkspaceRoute;

  if (WorkspaceRoute !== undefined) {
    return (
      <Suspense fallback={null}>
        <WorkspaceRoute host={host} workspace={workspace} splat={splat} />
      </Suspense>
    );
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>This build cannot open workspace links</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>Open the link in the Trevize app instead.</T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go to your threads</T>
        </Button>
      </div>
    </main>
  );
}
