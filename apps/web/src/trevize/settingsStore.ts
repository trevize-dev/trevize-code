import { TrevizeApi, TrevizeCloudSession, TrevizeSync } from "@t3tools/client-runtime/trevize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { isHostedStaticApp } from "../hostedPairing";
import {
  dispatchLocalStorageChange,
  getLocalStorageItem,
  setLocalStorageItem,
} from "../hooks/useLocalStorage";

export const TREVIZE_SETTINGS_STORAGE_KEY = "t3code:trevize:v1";

export function defaultTrevizeBaseUrl(): string {
  return import.meta.env.VITE_TREVIZE_API_URL?.trim() || TrevizeApi.DEFAULT_TREVIZE_API_URL;
}

export function defaultTrevizeCloudServerUrl(): string {
  return TrevizeCloudSession.resolveTrevizeCloudServerUrl({
    buildDefaultUrl: import.meta.env.VITE_TREVIZE_CLOUD_SERVER_URL,
  });
}

export function resolveStoredTrevizeCloudServerUrl(
  settings: Pick<TrevizeSync.TrevizeClientSettings, "cloudServerUrl"> = readStoredTrevizeSettings(),
): string {
  return TrevizeCloudSession.resolveTrevizeCloudServerUrl({
    configuredUrl: settings.cloudServerUrl,
    buildDefaultUrl: defaultTrevizeCloudServerUrl(),
  });
}

export function defaultTrevizeSettings(): TrevizeSync.TrevizeClientSettings {
  return TrevizeSync.defaultTrevizeClientSettings(defaultTrevizeBaseUrl());
}

export function readStoredTrevizeSettings(): TrevizeSync.TrevizeClientSettings {
  try {
    return (
      getLocalStorageItem(TREVIZE_SETTINGS_STORAGE_KEY, TrevizeSync.TrevizeClientSettings) ??
      defaultTrevizeSettings()
    );
  } catch {
    return defaultTrevizeSettings();
  }
}

/** Writes the settings and re-renders every `useLocalStorage` reader of them. */
export function updateStoredTrevizeSettings(
  f: (current: TrevizeSync.TrevizeClientSettings) => TrevizeSync.TrevizeClientSettings,
): void {
  try {
    setLocalStorageItem(
      TREVIZE_SETTINGS_STORAGE_KEY,
      f(readStoredTrevizeSettings()),
      TrevizeSync.TrevizeClientSettings,
    );
    dispatchLocalStorageChange(TREVIZE_SETTINGS_STORAGE_KEY);
  } catch (error) {
    console.error("[TREVIZE] Could not save Trevize settings.", error);
  }
}

/**
 * The settings the sync runs with. The hosted web app never pairs environments
 * in the background: listing threads must not connect to sandboxes, so an
 * environment is paired only when one of its threads is opened.
 */
export function syncSettings(
  settings: TrevizeSync.TrevizeClientSettings,
  hosted: boolean = isHostedStaticApp(),
): TrevizeSync.TrevizeClientSettings {
  return hosted ? { ...settings, autoConnect: false } : settings;
}

/**
 * The same local storage item the Trevize Cloud settings read through
 * `useLocalStorage`, so a sync that records managed origins re-renders them.
 */
export const layerTrevizeSettingsStore = Layer.succeed(
  TrevizeSync.TrevizeSettingsStore,
  TrevizeSync.TrevizeSettingsStore.of({
    get: Effect.sync(() => syncSettings(readStoredTrevizeSettings())),
    update: Effect.fn("TrevizeSettingsStore.update")((f) =>
      Effect.sync(() => updateStoredTrevizeSettings(f)),
    ),
  }),
);
