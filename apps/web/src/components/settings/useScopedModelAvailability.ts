import { resolveProvidersForCwd } from "@t3tools/client-runtime/providerSkills";
import {
  isProviderCheckoutInvestigationCapable,
  type ProviderInstanceId,
  textGeneratorForSelection,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import {
  getCustomModelOptionsByInstance,
  getTextGenerationModelOptionsByInstance,
} from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import {
  readProjectProviders,
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
} from "../../state/environments";
import { useSettingsScope } from "./SettingsScopeContext";

export function useScopedModelDisabledReason(
  settings: UnifiedSettings,
  entries: readonly ProviderInstanceEntry[],
  textGeneration = false,
  requireCheckoutInvestigation = false,
) {
  const gt = useGT();
  const { scope, targets } = useSettingsScope();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  return (instanceId: ProviderInstanceId, model: string): string | null => {
    const sourceEntry = entries.find((entry) => entry.instanceId === instanceId);
    const shownGenerator = textGeneratorForSelection(settings, instanceId);
    for (const candidate of targets) {
      const environment = environments.find(
        (entry) => entry.environmentId === candidate.environmentId,
      );
      const unavailable = environment
        ? gt`This model is unavailable on ${{ environment: environment.label }}. Select that environment to choose its model separately.`
        : gt`This model is unavailable on a selected environment. Select that environment to choose its model separately.`;
      const generator = textGeneratorForSelection(candidate.settings, instanceId);
      if (shownGenerator !== undefined || generator !== undefined) {
        // Only the shown environment's model list is loaded; elsewhere it must reach the same API.
        if (
          !generator?.enabled ||
          generator.kind !== shownGenerator?.kind ||
          generator.baseUrl !== shownGenerator.baseUrl
        ) {
          return unavailable;
        }
        continue;
      }
      const rawProviders = providersByEnvironment.get(candidate.environmentId);
      if (!environment?.serverConfig || !rawProviders) continue;
      const member =
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members.find(
              (item) =>
                item.environmentId === candidate.environmentId && item.id === candidate.projectId,
            )
          : undefined;
      const providers =
        rawProviders.length > 0
          ? resolveProvidersForCwd(rawProviders, member?.workspaceRoot ?? null)
          : readProjectProviders(candidate.environmentId, member?.workspaceRoot ?? null);
      const eligibleProviders = requireCheckoutInvestigation
        ? providers.filter(isProviderCheckoutInvestigationCapable)
        : providers;
      const entry = applyProviderInstanceSettings(
        deriveProviderInstanceEntries(eligibleProviders),
        candidate.settings,
        candidate.projectId,
      ).find((option) => option.instanceId === instanceId);
      const optionsForInstance = textGeneration
        ? getTextGenerationModelOptionsByInstance
        : getCustomModelOptionsByInstance;
      const options = optionsForInstance(
        mergeEnvironmentSettings(candidate.settings, settings),
        eligibleProviders,
      ).get(instanceId);
      if (
        !entry?.enabled ||
        !entry.isAvailable ||
        entry.driverKind !== sourceEntry?.driverKind ||
        !options?.some((option) => option.slug === model && !option.isUnavailable)
      ) {
        return unavailable;
      }
    }
    return null;
  };
}
