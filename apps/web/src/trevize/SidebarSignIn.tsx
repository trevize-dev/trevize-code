import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { T } from "gt-react";
import { LogInIcon } from "lucide-react";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "~/components/ui/sidebar";
import * as Trevize from "./commands";

/** The way in while signed out: the rail and its workspaces only appear after signing in. */
export function SidebarSignIn() {
  const signedIn = AsyncResult.value(useAtomValue(Trevize.hasCredentialAtom));
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  // Nothing while the stored sign-in is read, so a signed-in start never flashes this.
  if (Option.isNone(signedIn) || signedIn.value) return null;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            void navigate({ to: "/settings/connections", hash: "trevize-cloud" });
          }}
        >
          <LogInIcon />
          <span>
            <T>Sign in to Trevize</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
