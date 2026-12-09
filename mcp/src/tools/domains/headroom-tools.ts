/**
 * @file headroom-tools.ts
 * @description Read-only MCP tools for the local Headroom token-compression proxy: status, savings, recent compressed requests, and addon state. Starting the proxy, global routing, learn apply and addon installs stay behind the dashboard's human confirmation and are not exposed here.
 * @author Caglar Ulkuderner
 */

import { z } from "zod";
import { registrarFor } from "../../core/tool-registry.js";
import type { ToolContext } from "../../types/tool-context.js";

/**
 * Registers the read-only `/api/headroom/*` tools.
 *
 * @param context - Shared tool context.
 */
export function registerHeadroomTools(context: ToolContext): void {
  const { api } = context;
  const register = registrarFor(context);

  register(
    "dashboard_get_headroom_status",
    "Headroom proxy state: who owns port 6767, health, engine version, global routing.",
    {},
    async () => api.get("/api/headroom/status")
  );

  register(
    "dashboard_get_headroom_savings",
    "Headroom token savings: totals, by source, by agent, by project, and per day.",
    { range: z.enum(["7d", "30d", "90d"]).optional() },
    async (args) =>
      api.get("/api/headroom/savings", { query: { range: args.range as string | undefined } })
  );

  register(
    "dashboard_get_headroom_activity",
    "Recent requests compressed by Headroom (token counts only, no prompt text).",
    {},
    async () => api.get("/api/headroom/activity")
  );

  register(
    "dashboard_get_headroom_addons",
    "Token-saving addons (rtk, markitdown, serena, codebase-memory, context7, ponytail, caveman, chisle): installed or not.",
    {},
    async () => api.get("/api/headroom/addons")
  );
}
