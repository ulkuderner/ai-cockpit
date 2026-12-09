/**
 * @file OpenAPI fragment for /api/worktrees: the git worktrees of repos the cockpit knows and their guarded cleanup.
 * @author Caglar Ulkuderner
 */

const tags = [
  {
    name: "Worktrees",
    description:
      "Git worktrees of repos the cockpit already knows (flow runs, Run Agent runs, the community clone).",
  },
];

const obj = { type: "object", additionalProperties: true };
const json = (description) => ({ description, content: { "application/json": { schema: obj } } });

const paths = {
  "/api/worktrees": {
    get: {
      tags: ["Worktrees"],
      operationId: "listWorktrees",
      summary: "Worktrees of known repos",
      description:
        "`git worktree list --porcelain` per known repo. Each worktree: path, branch, head, main, detached, locked, missing, dirty, upstream, base (upstream, else the main worktree's branch), ahead/behind against base, merged (branch tip is an ancestor of the main branch), created_at, run (the oldest flow run in that directory: id, flow, status) and removable (not main, not locked, clean and merged).",
      responses: { 200: json("{ repos: [{ repo, main_branch, worktrees, error? }] }") },
    },
  },
  "/api/worktrees/remove": {
    post: {
      tags: ["Worktrees"],
      operationId: "removeWorktree",
      summary: "Remove a clean, merged worktree",
      description:
        "Runs `git worktree remove <path>` (never --force; the branch is kept) only when `path` is one of the listed worktrees, is not the main worktree and is still clean and merged at request time. Same-origin guarded.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["path"],
              properties: { path: { type: "string" } },
            },
          },
        },
      },
      responses: {
        200: json("{ removed: path }"),
        400: json("Not a listed worktree, or the main worktree"),
        403: json("Cross-origin request"),
        409: json("Dirty, unmerged or locked; or git refused"),
      },
    },
  },
};

module.exports = { tags, schemas: {}, paths };
