// Tests for the questions: each one is asked only when it applies, and `answer` refuses invalid
// values, irrelevant questions, and changes to answers that a step already used.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
// `describe()` and `test()` from `node:test` return promises that the test runner awaits.
/* oxlint-disable typescript/no-floating-promises */

import { plan } from "../planner.ts";
import { checkAnswer, question } from "../questions.ts";
import { readLocal } from "../state.ts";
import type { Context } from "../types.ts";
import {
  freshContext,
  SCENARIOS,
  SHARED_ANSWERS,
  walk,
  type Scenario,
  type WorldOptions,
} from "./world.ts";

// The questions that a scenario should hear, worked out from the rules in the brief rather than
// from the question specs, so the test can disagree with them.
function expectedQuestions(scenario: Scenario, world: WorldOptions): string[] {
  const parts = (scenario.parts ?? "").split(",");
  const mcp = parts.includes("mcp");
  const web = parts.includes("web");
  const mode = mcp ? scenario["sign-in"] : undefined;
  const access = (web && scenario["web-access"] === "private") || mode === "access";
  const expected = [
    "brief",
    "display-name",
    "description",
    "parts",
    "database",
    "hostname",
    "license",
  ];
  if (mcp) {
    expected.push("sign-in");
  }
  if (web) {
    expected.push("web-access");
  }
  if (access) {
    expected.push("who-may-sign-in");
  }
  if (world.accounts === 2) {
    expected.push("cloudflare-account");
  }
  if (world.subdomain === false) {
    expected.push("workers-subdomain");
  }
  if (mode === "github") {
    expected.push("allowed-github", "oauth-previews");
  }
  if (access && world.zeroTrust !== "with-pin") {
    expected.push("access-otp");
  }
  return expected.toSorted();
}

const WORLDS: WorldOptions[] = [
  { accounts: 1, subdomain: true, zeroTrust: "with-pin" },
  { accounts: 2, subdomain: false, zeroTrust: "none" },
  { accounts: 2, subdomain: true, zeroTrust: "cloudflare-only" },
];

describe("questions are asked only when relevant", () => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    WORLDS.forEach((world, index) => {
      test(`${name}, world ${String(index + 1)}`, () => {
        const { asked } = walk(scenario, world);
        assert.deepEqual(asked.toSorted(), expectedQuestions(scenario, world));
      });
    });
  }

  test("a clone without setup.local.json asks again only for who may sign in", () => {
    const ctx = walk(SCENARIOS["both access private"] ?? {}, WORLDS[0]).ctx;
    delete ctx.answers["who-may-sign-in"];
    ctx.local = { answers: {}, secretHashes: ctx.local.secretHashes, summaryShown: true };
    assert.deepEqual(plan(ctx), { kind: "question", key: "who-may-sign-in", problem: undefined });
    // The suggestion is the policy that the script reads back from the Access application.
    assert.equal(question("who-may-sign-in").suggest(ctx)?.value, "ada@example.com");
  });

  test("a setup.local.json with an answer that the script no longer asks for still loads", () => {
    const root = mkdtempSync(path.join(tmpdir(), "setup-state-test-"));
    writeFileSync(
      path.join(root, "setup.local.json"),
      JSON.stringify({
        answers: { "who-may-sign-in": "ada@example.com", "mcp-client": "not-now" },
        secretHashes: {},
      }),
    );
    assert.deepEqual(readLocal(root).answers, { "who-may-sign-in": "ada@example.com" });
  });
});

/** A context partway through a run: the answers given, the logins done. */
function answered(scenario: Scenario): Context {
  const ctx = freshContext();
  Object.assign(ctx.answers, { ...SHARED_ANSWERS, ...scenario });
  ctx.facts.github = { login: "octocat" };
  ctx.facts.wrangler = { accounts: [{ id: "0123456789abcdef0123456789abcdef", name: "Acme" }] };
  ctx.facts.workersSubdomain = "acme";
  return ctx;
}

function refused(key: string, value: string, ctx: Context): string {
  const result = checkAnswer(key, value, ctx);
  assert.equal(result.ok, false, `${key}=${value} was accepted`);
  return result.ok ? "" : result.reason;
}

function accepted(key: string, value: string, ctx: Context): void {
  const result = checkAnswer(key, value, ctx);
  assert.ok(result.ok, result.ok ? "" : result.reason);
}

describe("answers from the interview", () => {
  // The agent records what the interview settled before the script asks, in this order, so each
  // key's prerequisites are already answered.
  const INTERVIEW_ORDER = [
    "brief",
    "display-name",
    "description",
    "parts",
    "sign-in",
    "web-access",
    "who-may-sign-in",
    "database",
    "allowed-github",
    "hostname",
  ];

  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    test(`${name}: answer accepts every interview key before the script asks`, () => {
      const ctx = freshContext();
      const answers: Record<string, string> = { ...SHARED_ANSWERS, ...scenario };
      for (const key of INTERVIEW_ORDER) {
        const value = answers[key];
        if (value === undefined) {
          continue;
        }
        const check = checkAnswer(key, value, ctx);
        if (!check.ok && /applies only when/.test(check.reason)) {
          // A key that doesn't apply to this scenario, such as allowed-github without GitHub.
          continue;
        }
        assert.ok(check.ok, `${key}: ${check.ok ? "" : check.reason}`);
        ctx.answers[check.key] = check.value;
      }
      // The run then starts with the next unanswered question, never one the interview settled.
      const action = plan(ctx);
      assert.ok(
        action.kind !== "question" || !INTERVIEW_ORDER.includes(action.key),
        `the script asked ${action.kind === "question" ? action.key : ""} again`,
      );
    });
  }

  test("the brief comes first, and a short one is refused", () => {
    assert.deepEqual(plan(freshContext()), { kind: "question", key: "brief", problem: undefined });
    const result = checkAnswer("brief", "A tool.", freshContext());
    assert.ok(!result.ok && /characters/.test(result.reason));
    const spaced = checkAnswer(
      "brief",
      "  Tracks   requests\n for the team, and lists them first.  ",
      freshContext(),
    );
    assert.ok(spaced.ok && spaced.value === "Tracks requests for the team, and lists them first.");
  });
});

describe("answer", () => {
  test("refuses the project name and the owner, which come from the origin remote", () => {
    const ctx = freshContext();
    assert.match(refused("name", "other-name", ctx), /origin remote/);
    assert.match(refused("owner", "someone", ctx), /origin remote/);
  });

  test("refuses unknown keys and invalid values", () => {
    const ctx = answered(SCENARIOS["both github public"] ?? {});
    assert.match(refused("colour", "blue", ctx), /no question named colour/);
    refused("parts", "api", ctx);
    refused("sign-in", "password", ctx);
    refused("hostname", "not a host", ctx);
    refused("description", "Tracks requests. Sends mail.", ctx);
    refused("display-name", "Acme `Tools`", ctx);
    refused("who-may-sign-in", "not-an-email@", answered(SCENARIOS["web private"] ?? {}));
    refused("allowed-github", "has space", ctx);
    refused("cloudflare-account", "acme", ctx);
    refused("database", "postgres", ctx);
    // The MCP client task is gone, so its key is unknown like any other.
    assert.match(refused("mcp-client", "done", ctx), /no question named mcp-client/);
  });

  test("refuses questions that the answers so far make irrelevant", () => {
    const mcpOnly = answered(SCENARIOS["mcp access"] ?? {});
    assert.match(refused("web-access", "private", mcpOnly), /keeps the web app/);
    refused("allowed-github", "octocat", mcpOnly);
    refused("oauth-previews", "yes", mcpOnly);
    const webOnly = answered(SCENARIOS["web public"] ?? {});
    refused("sign-in", "github", webOnly);
    refused("who-may-sign-in", "ada@example.com", webOnly);
    const fresh = freshContext();
    refused("sign-in", "github", fresh);
  });

  test("refuses workers.dev where a private web app sits next to GitHub OAuth or bearer mode", () => {
    for (const name of ["both github private", "both bearer private"]) {
      const ctx = answered(SCENARIOS[name] ?? {});
      assert.match(refused("hostname", "workers.dev", ctx), /custom domain/);
      accepted("hostname", "app.example.com", ctx);
    }
    accepted("hostname", "workers.dev", answered(SCENARIOS["both access private"] ?? {}));
  });

  test("refuses a new parts or sign-in answer after the prune step ran", () => {
    const pruned = answered(SCENARIOS["mcp bearer"] ?? {});
    pruned.repo.tree = { parts: ["mcp"], signIn: "bearer", d1: false, pristine: false };
    assert.match(refused("parts", "mcp,web", pruned), /prune step/);
    assert.match(refused("sign-in", "github", pruned), /prune step/);
    accepted("sign-in", "bearer", pruned);

    // Keeping the template as it is prunes nothing, so the step counts as run once the setup
    // has started changing the tree.
    const kept = answered({ ...SCENARIOS["both github public"], database: "d1" });
    accepted("parts", "mcp", kept);
    kept.repo.agentsBlock = true;
    assert.match(refused("parts", "mcp", kept), /prune step/);
  });

  test("refuses a new database answer after the prune step ran", () => {
    const pruned = answered(SCENARIOS["mcp bearer"] ?? {});
    pruned.repo.tree = { parts: ["mcp"], signIn: "bearer", d1: false, pristine: false };
    assert.match(refused("database", "d1", pruned), /prune step/);
    accepted("database", "none", pruned);

    // A tree that still holds the D1 files doesn't match the answer none, so prune hasn't run.
    const kept = answered({ ...SCENARIOS["both github public"], database: "d1" });
    kept.repo.agentsBlock = true;
    assert.match(refused("database", "none", kept), /prune step/);
    const unpruned = answered(SCENARIOS["both github public"] ?? {});
    unpruned.repo.agentsBlock = true;
    accepted("database", "d1", unpruned);
  });

  test("suggests no database, and says what KV and D1 are for", () => {
    for (const name of ["mcp bearer", "web public"]) {
      const suggestion = question("database").suggest(answered(SCENARIOS[name] ?? {}));
      assert.equal(suggestion?.value, "none", name);
      assert.match(suggestion?.reason ?? "", /filters, relates, or totals/, name);
    }
    const mcp = question("database").suggest(answered(SCENARIOS["mcp bearer"] ?? {}));
    assert.match(mcp?.reason ?? "", /KV/);
  });

  test("allows a new parts answer before the prune step", () => {
    const ctx = answered(SCENARIOS["mcp bearer"] ?? {});
    ctx.repo.agentsBlock = true;
    accepted("parts", "web", ctx);
    accepted("sign-in", "access", ctx);
  });

  test("refuses a new hostname once the config, an Access application, or a variable uses it", () => {
    const configured = answered(SCENARIOS["both github private"] ?? {});
    configured.repo.configuredHost = "tools.example.com";
    assert.match(refused("hostname", "app.example.com", configured), /wrangler\.jsonc/);
    accepted("hostname", "tools.example.com", configured);

    const protectedHost = answered(SCENARIOS["mcp access"] ?? {});
    protectedHost.facts.accessApps.allow = {
      id: "app",
      aud: "aud",
      domain: "acme-tools.acme.workers.dev",
      destinations: ["acme-tools.acme.workers.dev"],
      include: ["email:ada@example.com"],
      managedOAuth: true,
    };
    assert.match(refused("hostname", "app.example.com", protectedHost), /Access applications/);

    const variable = answered(SCENARIOS["web public"] ?? {});
    variable.facts.githubVariables.HEALTHCHECK_URL = "https://acme-tools.acme.workers.dev";
    assert.match(refused("hostname", "app.example.com", variable), /HEALTHCHECK_URL/);

    accepted("hostname", "app.example.com", answered(SCENARIOS["web public"] ?? {}));
  });

  test("allows who may sign in, allowed accounts, display name, and description at any time", () => {
    for (const name of ["both github private", "both access private"]) {
      const ctx = walk(SCENARIOS[name] ?? {}).ctx;
      accepted("display-name", "Acme Desk", ctx);
      accepted("description", "Answers questions about the Acme team.", ctx);
      accepted("description", "none", ctx);
      if (name === "both github private") {
        accepted("allowed-github", "octocat,hubot", ctx);
        accepted("allowed-github", "*", ctx);
      }
      accepted("who-may-sign-in", "grace@example.com,example.org", ctx);
    }
  });

  test("keeps who may sign in out of setup.json", () => {
    const ctx = answered(SCENARIOS["both access private"] ?? {});
    const result = checkAnswer("who-may-sign-in", "ada@example.com", ctx);
    assert.ok(result.ok && result.store === "local");
    const shared = checkAnswer("display-name", "Acme", ctx);
    assert.ok(shared.ok && shared.store === "shared");
  });

  test("normalizes values", () => {
    const ctx = answered(SCENARIOS["both access public"] ?? {});
    assert.deepEqual(checkAnswer("parts", "web,mcp", ctx), {
      ok: true,
      key: "parts",
      value: "mcp,web",
      store: "shared",
    });
    const description = checkAnswer("description", "Tracks requests", ctx);
    assert.ok(description.ok && description.value === "Tracks requests.");
    const people = checkAnswer("who-may-sign-in", " Ada@Example.com , example.com ", ctx);
    assert.ok(people.ok && people.value === "ada@example.com,example.com");
  });
});

/** A context partway through a run, with the zones and the Worker domains that the account has. */
function withDomains(scenario: Scenario, zones: string[], domains: [string, string][]): Context {
  const ctx = answered(scenario);
  delete ctx.answers.hostname;
  ctx.facts.zones = zones.map((name, index) => ({ id: `z${String(index)}`, name }));
  ctx.facts.workerDomains = domains.map(([service, zoneName]) => ({
    hostname: `${service}.${zoneName}`,
    zoneName,
    service,
  }));
  return ctx;
}

describe("the hostname suggestion", () => {
  test("stays workers.dev when no other Worker has a custom domain", () => {
    const ctx = withDomains(
      SCENARIOS["mcp access"] ?? {},
      ["example.com"],
      [["acme-tools", "example.com"]],
    );
    const spec = question("hostname");
    assert.equal(spec.suggest(ctx)?.value, "workers.dev");
    assert.equal(spec.options(ctx)?.[0]?.value, "workers.dev");
  });

  test("follows the zone that most of the account's other Workers use", () => {
    const ctx = withDomains(
      SCENARIOS["mcp access"] ?? {},
      ["example.com", "acme.dev"],
      [
        ["billing", "acme.dev"],
        ["billing", "acme.dev"],
        ["notes", "acme.dev"],
        ["blog", "example.com"],
      ],
    );
    const spec = question("hostname");
    assert.deepEqual(spec.suggest(ctx), {
      value: "acme-tools.acme.dev",
      reason: "2 other Workers in the account serve custom domains on the zone acme.dev.",
    });
    assert.deepEqual(
      spec.options(ctx)?.map((option) => option.value),
      ["acme-tools.acme.dev", "workers.dev", "acme-tools.example.com"],
    );
    accepted("hostname", "acme-tools.acme.dev", ctx);
  });

  test("prefers the same zone when the project needs a custom domain", () => {
    const ctx = withDomains(
      SCENARIOS["both bearer private"] ?? {},
      ["example.com", "acme.dev"],
      [["notes", "acme.dev"]],
    );
    assert.deepEqual(question("hostname").suggest(ctx), {
      value: "acme-tools.acme.dev",
      reason:
        "This combination needs a custom domain, and 1 other Worker in the account serves a custom domain on the zone acme.dev.",
    });
  });
});
