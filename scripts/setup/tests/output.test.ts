// Tests for what a run prints for a task and for done: a task that the agent can do itself says so
// first and still carries the person's instruction, and the done report tells how to connect a
// client as information, never as an open task.
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { renderDone, renderTask } from "../output.ts";
import type { Context, TaskId } from "../types.ts";
import { contextWithFiles } from "./fakes.ts";

// `describe()` and `test()` from `node:test` return promises that the test runner awaits.
/* oxlint-disable typescript/no-floating-promises */

function taskLines(ctx: Context, id: TaskId): string[] {
  return renderTask(ctx, { kind: "task", id, remaining: 1, maybeMore: false });
}

function doneText(ctx: Context): string {
  return renderDone(ctx, { kind: "done", skipped: [] }).join("\n");
}

describe("the TASK block", () => {
  test("the token task offers the agent's way first, then the person's", () => {
    const ctx = contextWithFiles({
      parts: "mcp,web",
      "sign-in": "access",
      "web-access": "private",
      hostname: "tools.example.com",
      database: "none",
    });
    const lines = taskLines(ctx, "cloudflare-api-token");
    const yourself = lines.indexOf("You can do this task yourself:");
    const relay = lines.indexOf(
      "If you have none of those tools, relay this instruction to the person:",
    );
    assert.ok(yourself !== -1 && relay > yourself, lines.join("\n"));
    assert.ok(!lines.includes("Relay this instruction to the person:"));
    const agent = lines.slice(yourself, relay).join("\n");
    assert.match(agent, /- A Cloudflare connector or API tool .*Account API Tokens Write/);
    assert.match(agent, /- A browser tool that's signed in to the Cloudflare dashboard/);
    assert.match(
      agent,
      /Workers Scripts Edit, Workers KV Storage Edit, and Account Settings Read on that account, and Workers Routes Edit on the zone example\.com/,
    );
    assert.ok(agent.includes(ctx.repo.apiTokenFile));
    // The person's instruction and link follow, as before.
    const person = lines.slice(relay).join("\n");
    assert.match(person, /Open the link, which fills in the permissions/);
    assert.match(person, /\nLink: https:\/\/dash\.cloudflare\.com\//);
    assert.match(lines.at(-1) ?? "", /^Next: when you finish the task yourself, or the person/);
  });

  test("a task that only the person can do reads as before", () => {
    const ctx = contextWithFiles({ parts: "web", hostname: "workers.dev" });
    const lines = taskLines(ctx, "login-github");
    assert.ok(lines.includes("Relay this instruction to the person:"));
    assert.ok(!lines.includes("You can do this task yourself:"));
    assert.match(lines.at(-1) ?? "", /^Next: wait until the person says it's done/);
  });
});

describe("the DONE report", () => {
  test("tells how to connect a client in Access mode, as information", () => {
    const ctx = contextWithFiles({ parts: "mcp", "sign-in": "access", hostname: "workers.dev" });
    const text = doneText(ctx);
    assert.match(text, /\nConnect a client\. This is information for the person to use later/);
    assert.match(text, /\n- MCP URL: https:\/\/acme-tools\.acme\.workers\.dev\/mcp\n/);
    assert.match(text, /Settings > Connectors > Add custom connector/);
    assert.match(
      text,
      /`claude mcp add --transport http acme-tools https:\/\/acme-tools\.acme\.workers\.dev\/mcp`/,
    );
    assert.doesNotMatch(text, /Open tasks|MCP client:|not now/);
  });

  test("gives the bearer command in bearer mode", () => {
    const ctx = contextWithFiles({ parts: "mcp", "sign-in": "bearer", hostname: "workers.dev" });
    const text = doneText(ctx);
    assert.match(text, /`claude mcp add-json acme-tools '\{"type":"http"/);
    assert.doesNotMatch(text, /Add custom connector/);
  });

  test("has no client part without the MCP endpoint", () => {
    const ctx = contextWithFiles({ parts: "web", "web-access": "public", hostname: "workers.dev" });
    assert.doesNotMatch(doneText(ctx), /Connect a client|MCP URL/);
  });
});
