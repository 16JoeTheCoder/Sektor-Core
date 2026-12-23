/** REST routes for snapshots and branches. */
import type { Hono } from "hono";
import { branchCreateSchema, branchMergeSchema } from "@sektor/core";
import { createBranch, discardBranch, listBranches, mergeBranch } from "./branches";
import { readBody, reply, type AppEnv } from "./http";
import { rollbackSnapshot } from "./patching";
import { listSnapshots } from "./snapshots";

export function registerAgents(app: Hono<AppEnv>): void {
  app.get("/api/agents/snapshots", async (c) => reply(c, "GET /api/agents/snapshots", await listSnapshots(c.env)));

  app.post("/api/agents/rollback/:id", async (c) => {
    const snapshot = await rollbackSnapshot(c.env, c.req.param("id"), c.get("principal").label);
    c.set("audit", { action: "snapshot.rollback", target: snapshot.target });
    return reply(c, "POST /api/agents/rollback/:id", snapshot);
  });

  app.get("/api/agents/branches", async (c) => reply(c, "GET /api/agents/branches", await listBranches(c.env)));

  app.post("/api/agents/branches", async (c) => {
    const body = await readBody(c, branchCreateSchema, 16_384);
    const branch = await createBranch(c.env, body);
    c.set("audit", { action: "branch.create", target: `branch:${body.slug}`, keys: body });
    return reply(c, "POST /api/agents/branches", branch, 201);
  });

  app.post("/api/agents/branches/:slug/merge", async (c) => {
    const slug = c.req.param("slug");
    const { strategy } = await readBody(c, branchMergeSchema, 4096);
    const pages = await mergeBranch(c.env, slug, strategy, c.get("principal").label);
    c.set("audit", { action: "branch.merge", target: `branch:${slug}` });
    return reply(c, "POST /api/agents/branches/:slug/merge", { merged: true, pages });
  });

  app.delete("/api/agents/branches/:slug", async (c) => {
    const slug = c.req.param("slug");
    await discardBranch(c.env, slug);
    c.set("audit", { action: "branch.discard", target: `branch:${slug}` });
    return reply(c, "DELETE /api/agents/branches/:slug", { deleted: true });
  });
}
