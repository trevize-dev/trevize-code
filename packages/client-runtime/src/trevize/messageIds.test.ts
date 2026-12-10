import { describe, expect, it } from "@effect/vitest";

import { messageIdForCommand, rewriteMessageIds } from "./messageIds.ts";

describe("messageIdForCommand", () => {
  it("matches the id Trevize's sandbox agent derives", () => {
    expect(messageIdForCommand("6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7")).toBe(
      "601a3f9e-867c-5ba2-9d1d-fef218d33dd5",
    );
    expect(messageIdForCommand("6F1C2A3B-4D5E-4F60-8A71-92B3C4D5E6F7")).toBe(
      "601a3f9e-867c-5ba2-9d1d-fef218d33dd5",
    );
  });
});

describe("rewriteMessageIds", () => {
  it("replaces mapped ids anywhere in the item", () => {
    const ids = new Map([["server_msg", "client_msg"]]);
    expect(
      rewriteMessageIds(
        {
          type: "thread.message-added",
          message: { id: "server_msg", text: "test" },
          runs: [{ id: "run_1", userMessageId: "server_msg" }],
          count: 1,
          missing: null,
        },
        ids,
      ),
    ).toEqual({
      type: "thread.message-added",
      message: { id: "client_msg", text: "test" },
      runs: [{ id: "run_1", userMessageId: "client_msg" }],
      count: 1,
      missing: null,
    });
  });
});
