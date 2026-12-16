/** Links into a workspace: shared thread URLs and links from email, Slack and other tools. */
export const WORKSPACE_ROUTE_PREFIX = "/workspace";
export const WORKSPACE_ROUTE_SEGMENT = WORKSPACE_ROUTE_PREFIX.slice(1);

/** Takes a pathname or a full href. */
export function isWorkspacePathname(href: string): boolean {
  const pathname = href.split(/[?#]/u, 1)[0] ?? "";
  return pathname === WORKSPACE_ROUTE_PREFIX || pathname.startsWith(`${WORKSPACE_ROUTE_PREFIX}/`);
}
