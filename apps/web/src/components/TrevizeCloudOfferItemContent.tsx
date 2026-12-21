import { useGT } from "gt-react";
import { CloudIcon } from "lucide-react";

import type { LocalProjectCloudOffer } from "../trevize/cloudProjectActions";

/**
 * The "Trevize Cloud" choice for a project the cloud does not have yet: picking it adds the
 * project there, or connects its repository first.
 */
export function TrevizeCloudOfferItemContent({ offer }: { offer: LocalProjectCloudOffer }) {
  const gt = useGT();
  const detail = offer._tag === "Connect" ? gt`Connect repository` : offer.workspaceName;
  return (
    <span className="flex w-full min-w-0 items-center gap-1.5">
      <CloudIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{gt`Trevize Cloud`}</span>
      {detail ? <span className="min-w-0 truncate text-muted-foreground">{detail}</span> : null}
    </span>
  );
}
