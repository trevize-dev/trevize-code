// Trevize: the hosted web app's thread list. It comes from Trevize's thread
// listing, so showing it never wakes or connects a sandbox; opening a thread
// does (see `useOpenMyTask`).
import { useAtomValue } from "@effect/atom-react";
import { TrevizeMyTasks } from "@t3tools/client-runtime/trevize";
import { useParams } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";

import * as Trevize from "./commands";
import { hostedSidebarThreads } from "./hostedThreads.logic";
import { useOpenMyTask } from "./MyTasks";
import { compactAge, spaceThreadTitle, ThreadStatusDot } from "./Spaces";

import { CollapsibleSectionHeader } from "~/components/ui/collapsible-section-header";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const THREADS_EXPANDED_STORAGE_KEY = "t3code:trevize:hosted-threads-expanded:v1";
const DEFAULT_SETTINGS = Trevize.defaultTrevizeSettings();

export function HostedThreadsSidebarSection() {
  const gt = useGT();
  const sync = useAtomValue(Trevize.syncStateValueAtom);
  const { open, openingTaskId } = useOpenMyTask();
  const { isMobile, setOpenMobile } = useSidebar();
  const activeThreadId = useParams({
    strict: false,
    select: (params) => ("threadId" in params ? params.threadId : undefined),
  });
  const [expanded, setExpanded] = useLocalStorage(
    THREADS_EXPANDED_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  const [settings] = useLocalStorage(
    Trevize.TREVIZE_SETTINGS_STORAGE_KEY,
    DEFAULT_SETTINGS,
    Trevize.TrevizeClientSettings,
  );
  if (!sync.signedIn) return null;
  // With the cloud adapter on, cloud threads are listed with every other
  // thread, and the old listing behind this section never syncs.
  if (settings.cloudAdapter) return null;
  const threads = hostedSidebarThreads(sync.spaceThreads, sync.environments);
  const environmentsById = new Map(
    sync.environments.map((environment) => [environment.id, environment]),
  );

  return (
    <section aria-label={gt`Threads`} className="mb-2">
      <CollapsibleSectionHeader expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <T>Threads</T>
      </CollapsibleSectionHeader>
      {expanded ? (
        <SidebarMenu>
          {threads.map((thread) => (
            <SidebarMenuItem key={thread.id}>
              <SidebarMenuButton
                isActive={thread.runtimeThreadId === activeThreadId}
                disabled={openingTaskId === thread.id}
                onClick={() => {
                  void open(thread);
                  if (isMobile) setOpenMobile(false);
                }}
              >
                {openingTaskId === thread.id ? (
                  <Spinner size="sm" />
                ) : (
                  <ThreadStatusDot thread={thread} />
                )}
                <span className="min-w-0 flex-1 truncate text-sidebar-foreground">
                  {spaceThreadTitle(thread)}
                </span>
                <span className="max-w-24 shrink truncate text-xs text-muted-foreground">
                  {thread.environmentTitle ??
                    environmentsById.get(thread.environmentId)?.title ??
                    ""}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {compactAge(TrevizeMyTasks.myTaskActivityAt(thread))}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
          {threads.length === 0 ? (
            <p className="px-2 py-2 text-xs text-sidebar-muted-foreground">
              {sync.lastSyncedAt === null ? <T>Loading threads…</T> : <T>No active threads</T>}
            </p>
          ) : null}
        </SidebarMenu>
      ) : null}
    </section>
  );
}
