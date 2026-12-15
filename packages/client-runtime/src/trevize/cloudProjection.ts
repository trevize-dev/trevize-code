import { EnvironmentId } from "@t3tools/contracts";

export const TREVIZE_CLOUD_ENVIRONMENT_ID = EnvironmentId.make("trevize-cloud");
export const TREVIZE_CLOUD_CONNECTION_ID = "trevize:cloud";
export const TREVIZE_CLOUD_LABEL = "Trevize Cloud";
const TREVIZE_CLOUD_ROOT = "/trevize";

export function cloudProjectWorkspaceRoot(projectId: string): string {
  return `${TREVIZE_CLOUD_ROOT}/${projectId}`;
}

export function parseCloudProjectIdFromWorkspaceRoot(cwd: string): string | null {
  const trimmed = cwd.trim();
  const prefix = `${TREVIZE_CLOUD_ROOT}/`;
  if (!trimmed.startsWith(prefix)) {
    return null;
  }
  const rest = trimmed.slice(prefix.length);
  const slashIndex = rest.indexOf("/");
  const candidate = (slashIndex === -1 ? rest : rest.slice(0, slashIndex)).trim();
  if (candidate.length === 0 || candidate === "." || candidate === "..") {
    return null;
  }
  return candidate;
}
