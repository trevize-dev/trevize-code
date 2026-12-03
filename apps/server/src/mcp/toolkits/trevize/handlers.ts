import * as Effect from "effect/Effect";

import * as TrevizeSandboxes from "../../../trevize/TrevizeSandboxes.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TrevizeToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(TrevizeToolkit, {
  // Starting one links it here, an environment setting like t3_environment_link.
  t3_sandbox_start: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const sandboxes = yield* TrevizeSandboxes.TrevizeSandboxes;
      return yield* sandboxes.start(scope, input);
    }),
  ),
  t3_sandbox_archive: McpToolAccess.writesEnvironment((input) =>
    TrevizeSandboxes.TrevizeSandboxes.pipe(Effect.flatMap((sandboxes) => sandboxes.archive(input))),
  ),
});
