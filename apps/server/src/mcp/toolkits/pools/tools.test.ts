// Fork: agent pools.
import * as Context from "effect/Context";
import * as McpSchema from "effect/ai/McpSchema";
import { describe, expect, it } from "vite-plus/test";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { PoolsToolkit } from "./tools.ts";

describe("PoolsToolkit", () => {
  // The MCP server refuses to start when a tool that acts as its caller is offered to outside clients.
  it("hides every pool tool from outside clients", () => {
    for (const tool of Object.values(PoolsToolkit.tools)) {
      expect(Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen), tool.name).toBe(
        McpInvocationContext.hiddenFromOutsideClients,
      );
    }
  });
});
