/**
 * @file OpenAPI fragment for /api/memory-map: instruction and memory files agents load, read only.
 * @author Caglar Ulkuderner
 */

const tags = [
  {
    name: "Memory map",
    description: "Instruction and memory files agents load, with size and Read counts. Read only.",
  },
];

const paths = {
  "/api/memory-map": {
    get: {
      tags: ["Memory map"],
      operationId: "getMemoryMap",
      summary: "Instruction and memory files with read counts",
      description:
        "~/.claude/CLAUDE.md, CLAUDE.md / CLAUDE.local.md / AGENTS.md in session cwds and ~/.claude/projects/*/memory/*.md. Each file: path, source (global, project, memory), project, bytes, tokens (bytes / 4), mtime, reads and last_read_at (Read tool events in the window), and frontmatter name / description for memory files. Files are only stat'ed (frontmatter from the first 4 KB); bodies are never returned. Paths outside the home dir, symlinks pointing out of it included, are skipped; at most 400 files (truncated: true when more).",
      parameters: [
        {
          name: "days",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: 365, default: 30 },
        },
      ],
      responses: {
        200: {
          description: "{ days, files, truncated }",
          content: {
            "application/json": { schema: { type: "object", additionalProperties: true } },
          },
        },
      },
    },
  },
};

module.exports = { tags, schemas: {}, paths };
