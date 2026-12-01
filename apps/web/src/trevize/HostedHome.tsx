// Trevize: home screen of the hosted web app while no cloud environment is
// connected. Replaces upstream's "connect a computer" steps, which do not apply:
// Trevize connects running environments itself after sign-in.
import { useAtomValue } from "@effect/atom-react";
import { T } from "gt-react";

import * as Trevize from "./commands";

import { APP_BASE_NAME } from "~/branding";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "~/components/ui/empty";
import { SidebarInset } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { useAtomCommand } from "~/state/use-atom-command";

export function HostedHome() {
  const sync = useAtomValue(Trevize.syncStateValueAtom);
  const syncNow = useAtomCommand(Trevize.syncNow);
  const loading = sync.lastSyncedAt === null && sync.error === null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={false} className="border-b border-border">
          <span className="text-sm font-medium text-foreground md:text-muted-foreground/60">
            {APP_BASE_NAME}
          </span>
        </WorkspacePageHeader>

        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            {loading ? (
              <>
                <EmptyTitle>
                  <T>Loading your cloud sessions</T>
                </EmptyTitle>
                <EmptyDescription>
                  <Spinner size="sm" />
                </EmptyDescription>
              </>
            ) : sync.error !== null ? (
              <>
                <EmptyTitle>
                  <T>Couldn’t reach Trevize</T>
                </EmptyTitle>
                <EmptyDescription>{sync.error}</EmptyDescription>
              </>
            ) : (
              <>
                <EmptyTitle>
                  <T>No running sessions</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>
                    Threads on your running cloud environments show up in the sidebar. Open a space
                    to work with its agents.
                  </T>
                </EmptyDescription>
              </>
            )}
          </EmptyHeader>
          {loading ? null : (
            <EmptyContent>
              <Button size="sm" variant="outline" onClick={() => void syncNow()}>
                <T>Check again</T>
              </Button>
            </EmptyContent>
          )}
        </Empty>
      </div>
    </SidebarInset>
  );
}
