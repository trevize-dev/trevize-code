import type { AppExtension, AppSettingsPage } from "./types";

const EXTENSION_SETTINGS_PATH_PREFIX = "/settings/extension/";

export function extensionSettingsPagePath(pageId: string): string {
  return `${EXTENSION_SETTINGS_PATH_PREFIX}${encodeURIComponent(pageId)}`;
}

export function isExtensionSettingsPath(pathname: string): boolean {
  return pathname.startsWith(EXTENSION_SETTINGS_PATH_PREFIX);
}

/** The extension page a `/settings/extension/$pageId` path shows, or `null` (always in the public build). */
export function resolveExtensionSettingsPage(
  extension: Pick<AppExtension, "settingsSection">,
  pathname: string,
): AppSettingsPage | null {
  if (!isExtensionSettingsPath(pathname)) return null;
  const segment = pathname.slice(EXTENSION_SETTINGS_PATH_PREFIX.length).replace(/\/+$/, "");
  let pageId: string;
  try {
    pageId = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return extension.settingsSection?.pages.find((page) => page.id === pageId) ?? null;
}
