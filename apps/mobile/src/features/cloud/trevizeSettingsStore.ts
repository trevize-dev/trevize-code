// Trevize: keeps the Trevize Cloud sync settings, mainly `managedOrigins`, so
// the sync only ever removes saved environments Trevize handed out. Mobile has
// no settings page for them, and turns the virtual Trevize Cloud environment on.
import { TrevizeApi, TrevizeCloudSession, TrevizeSync } from "@t3tools/client-runtime/trevize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SecureStore from "expo-secure-store";

import { whenProtectedDataAvailable } from "../../lib/protectedData";

const STORAGE_KEY = "t3code.trevize-settings.v1";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(TrevizeSync.TrevizeClientSettings));
const encode = Schema.encodeSync(Schema.fromJsonString(TrevizeSync.TrevizeClientSettings));

let cached: TrevizeSync.TrevizeClientSettings | undefined;

function defaultMobileTrevizeSettings(): TrevizeSync.TrevizeClientSettings {
  return {
    ...TrevizeSync.defaultTrevizeClientSettings(TrevizeApi.DEFAULT_TREVIZE_API_URL),
    cloudAdapter: true,
  };
}

export function defaultTrevizeCloudServerUrl(): string {
  return TrevizeCloudSession.resolveTrevizeCloudServerUrl({
    buildDefaultUrl: process.env.EXPO_PUBLIC_TREVIZE_CLOUD_SERVER_URL,
  });
}

function readCachedTrevizeSettings(): TrevizeSync.TrevizeClientSettings {
  return cached ?? defaultMobileTrevizeSettings();
}

export function resolveMobileTrevizeCloudServerUrl(
  settings: Pick<TrevizeSync.TrevizeClientSettings, "cloudServerUrl"> = readCachedTrevizeSettings(),
): string {
  return TrevizeCloudSession.resolveTrevizeCloudServerUrl({
    configuredUrl: settings.cloudServerUrl,
    buildDefaultUrl: defaultTrevizeCloudServerUrl(),
  });
}

export function resolveMobileTrevizeCloudAdapterOverrides(
  settings: Pick<
    TrevizeSync.TrevizeClientSettings,
    "cloudAdapterOverrides"
  > = readCachedTrevizeSettings(),
) {
  return settings.cloudAdapterOverrides;
}

export const readTrevizeSettings = Effect.promise(async () => {
  if (cached) return cached;
  await whenProtectedDataAvailable();
  const raw = await SecureStore.getItemAsync(STORAGE_KEY).catch(() => null);
  const stored = raw === null ? undefined : decode(raw);
  const settings = stored?._tag === "Some" ? stored.value : defaultMobileTrevizeSettings();
  cached = { ...settings, cloudAdapter: true };
  return cached;
});

export const layerTrevizeSettingsStore = Layer.succeed(
  TrevizeSync.TrevizeSettingsStore,
  TrevizeSync.TrevizeSettingsStore.of({
    get: readTrevizeSettings,
    update: Effect.fn("TrevizeSettingsStore.update")(function* (f) {
      const next = f(yield* readTrevizeSettings);
      cached = next;
      yield* Effect.promise(() =>
        SecureStore.setItemAsync(STORAGE_KEY, encode(next)).catch((error: unknown) => {
          console.error("[TREVIZE] Could not save Trevize settings.", error);
        }),
      );
    }),
  }),
);
