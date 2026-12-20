// Formats what a run prints. A coding agent reads the output and relays parts of it to a person,
// so every action has the same shape: a first line that names the kind of action and its key,
// the body, and a last line that starts with "Next:" and says what the agent does after it.
import { devPort, hasD1, hasMcp, host, signIn } from "./derive.ts";
import { question } from "./questions.ts";
import { STEPS } from "./steps.ts";
import { task } from "./tasks.ts";
import type { Action, Context, StepId } from "./types.ts";

/** The command that runs the next action. */
export const RUN = "node scripts/setup.ts";

function resume(ctx: Context): string[] {
  return [
    `Project folder: ${ctx.repo.root}`,
    `To resume in a new session, tell the agent: "Continue the setup in ${ctx.repo.root}. Run \`${RUN}\` and follow what it prints."`,
  ];
}

/** The lines for a question. */
export function renderQuestion(
  ctx: Context,
  action: Extract<Action, { kind: "question" }>,
): string[] {
  const spec = question(action.key);
  const lines = [`QUESTION: ${action.key}`];
  lines.push(
    spec.decides === "person"
      ? "The person answers this one. If they already answered it in their own words, record that answer. Otherwise ask them this question, and nothing else in the same message. Use your structured question tool if you have one, put everything that they need into the question, and lead with the suggested answer."
      : "You answer this one. Decide it from the interview and record it. Don't ask the person, unless a line of this block names a case where they choose. If they already said what they want here, record that.",
    "",
  );
  if (action.problem !== undefined) {
    lines.push(
      `The recorded answer, ${ctx.answers[action.key] ?? ""}, doesn't work: ${action.problem}`,
      "",
    );
  }
  lines.push(spec.prompt, ...spec.help(ctx));
  const options = spec.options(ctx);
  if (options === undefined) {
    lines.push("", `Answer format: ${spec.format}`);
  } else {
    lines.push("", "Options:", ...options.map((option) => `- ${option.value}: ${option.label}`));
  }
  const suggestion = spec.suggest(ctx);
  lines.push(
    "",
    suggestion === undefined
      ? "Suggested answer: none. The script found nothing to suggest."
      : `Suggested answer: ${suggestion.value}. ${suggestion.reason}`,
    "",
    `Next: record the answer with \`${RUN} answer ${action.key} <value>\`, quoting a value that has spaces, then run \`${RUN}\` again.`,
  );
  return lines;
}

/** The lines for a person task. */
export function renderTask(ctx: Context, action: Extract<Action, { kind: "task" }>): string[] {
  const spec = task(action.id);
  const others = action.remaining - 1;
  const maybe = action.maybeMore
    ? ", and one more if the account has no Zero Trust organization yet"
    : "";
  const lines = [
    `TASK: ${action.id}`,
    `Setup is not finished. Waiting on: ${spec.title}`,
    others === 0 && !action.maybeMore
      ? "This is the last person task in this block."
      : `Person tasks left in this block: ${String(action.remaining)}, this one included${maybe}.`,
    "",
  ];
  if (spec.agent === undefined) {
    lines.push("Relay this instruction to the person:");
  } else {
    lines.push(
      "You can do this task yourself:",
      ...spec.agent(ctx),
      "",
      "If you have none of those tools, relay this instruction to the person:",
    );
  }
  lines.push(
    ...spec.instruction(ctx),
    `Link: ${spec.link(ctx)}`,
    "",
    `How the script sees that it's done: ${spec.detection(ctx)}`,
    "",
    ...resume(ctx),
    "",
    spec.agent === undefined
      ? `Next: wait until the person says it's done, then run \`${RUN}\` again.`
      : `Next: when you finish the task yourself, or the person says it's done, run \`${RUN}\` again.`,
  );
  return lines;
}

/** The first lines of a step, printed before it runs. */
export function renderStepStart(ctx: Context, id: StepId): string[] {
  return [`STEP: ${id}`, STEPS[id].title(ctx), ""];
}

/** The lines after a step that finished. */
export function renderStepDone(): string[] {
  return ["", "Result: the step finished."];
}

/** The lines after a step that failed. */
export function renderStepFailed(ctx: Context, message: string): string[] {
  return [
    "",
    `Result: the step failed. ${message}`,
    "Setup is not finished.",
    ...resume(ctx),
    `Next: fix the cause, then run \`${RUN}\` again. If only the person can fix it, relay this result and wait for them.`,
  ];
}

/** The lines for a remote step that fixture mode skipped. */
export function renderSkipped(ctx: Context, id: StepId): string[] {
  return [
    `STEP: ${id}`,
    STEPS[id].title(ctx),
    "",
    "Result: skipped, because fixture mode turns off every remote step.",
  ];
}

/** The lines for a wait. */
export function renderWait(ctx: Context, action: Extract<Action, { kind: "wait" }>): string[] {
  return [
    `WAIT: ${action.id}`,
    `Setup is waiting on ${action.url ?? "the deploy workflow run for HEAD, which hasn't started yet"}.`,
    ...resume(ctx),
    `Next: run \`${RUN}\` again in about a minute.`,
  ];
}

// The Claude Code server entry for bearer mode. Its `headersHelper` command reads the token from
// `.dev.vars` when Claude Code connects, so the token stays out of every command line.
function bearerServerJson(ctx: Context, url: string): string {
  const devVars = `${ctx.repo.root}/.dev.vars`;
  const helper = `echo "{\\"Authorization\\":\\"Bearer $(grep ^MCP_BEARER_TOKEN= ${devVars} | cut -d= -f2-)\\"}"`;
  return JSON.stringify({ type: "http", url, headersHelper: helper });
}

/**
 * How the person connects an MCP client once setup is done, for the done reports. It's
 * information for later, not a task, so setup never waits on it. Empty without the MCP endpoint.
 */
export function renderConnect(ctx: Context): string[] {
  if (!hasMcp(ctx.answers)) {
    return [];
  }
  const url = `https://${host(ctx) ?? "<host>"}/mcp`;
  const name = ctx.repo.origin.name;
  const lines = [
    "",
    "Connect a client. This is information for the person to use later, not a setup task. Any MCP client can connect to the MCP URL:",
    `- MCP URL: ${url}`,
  ];
  if (signIn(ctx.answers) === "bearer") {
    lines.push(
      `- Claude Code: run \`claude mcp add-json ${name} '${bearerServerJson(ctx, url)}'\`. Claude Code then reads the token from \`.dev.vars\` each time it connects, so the token never appears in a command or its configuration.`,
      "- Other clients: send the token from `.dev.vars` as `Authorization: Bearer <token>`.",
    );
  } else {
    lines.push(
      "- claude.ai: go to Settings > Connectors > Add custom connector, and enter the MCP URL.",
      `- Claude Code: run \`claude mcp add --transport http ${name} ${url}\`, then run \`/mcp\` in Claude Code to sign in.`,
    );
  }
  return lines;
}

/** The lines for done, with a report built from what the script read back. */
export function renderDone(ctx: Context, action: Extract<Action, { kind: "done" }>): string[] {
  const { owner, name } = ctx.repo.origin;
  const hostname = host(ctx);
  const { facts } = ctx;
  const lines = ["DONE"];
  lines.push(
    action.skipped.length === 0
      ? "Setup is finished. Every check passed."
      : "Setup is done except for the remote steps, which fixture mode turned off:",
    ...action.skipped.map((id) => `- ${id}: ${STEPS[id].title(ctx)}`),
    "",
    "Brief, which finish moves into the What to build section of AGENTS.md:",
    ctx.answers.brief ?? "(none recorded)",
  );
  lines.push(
    "",
    "Report:",
    `- Repository: https://github.com/${owner}/${name}`,
    `- Parts: ${ctx.answers.parts ?? ""}` +
      (signIn(ctx.answers) === undefined ? "" : `, MCP sign-in: ${signIn(ctx.answers) ?? ""}`) +
      (ctx.answers["web-access"] === undefined || !(ctx.answers.parts ?? "").includes("web")
        ? ""
        : `, web app: ${ctx.answers["web-access"]}`),
    `- Hostname: https://${hostname ?? "<host>"}` +
      (hasMcp(ctx.answers) ? `, MCP URL: https://${hostname ?? "<host>"}/mcp` : ""),
    `- Local dev URL: http://localhost:${String(devPort(name))}`,
  );
  if (hasMcp(ctx.answers)) {
    lines.push(
      `- KV namespaces: ${facts.kvNamespaces.production ?? "none"} for production, ${facts.kvNamespaces.preview ?? "none"} for Previews`,
    );
  }
  if (hasD1(ctx.answers)) {
    lines.push(
      `- D1 databases: ${name}-db (${facts.d1Databases.production ?? "none"}) for production, ${name}-db-preview (${facts.d1Databases.preview ?? "none"}) for Previews`,
    );
  }
  if (facts.accessApps.allow !== null) {
    lines.push(`- Access application AUD: ${facts.accessApps.allow.aud}`);
  }
  if (facts.deploy !== null) {
    lines.push(`- Deploy run: ${facts.deploy.url}, ${facts.deploy.status}`);
  }
  for (const check of facts.live ?? []) {
    lines.push(`- Live check ${check.name}: ${check.ok ? "passed" : "failed"}. ${check.detail}`);
  }
  lines.push(`- License: ${ctx.answers.license ?? "mit-0"}`, ...renderConnect(ctx));
  // Renovate is a suggestion for later and never a task, because a project works without it and
  // an installation on the whole GitHub account covers a new repository already.
  lines.push(
    "",
    "For later, once the app is built:",
    "- Renovate keeps the dependencies up to date from renovate.json5. If the Renovate GitHub app doesn't cover this repository already, install it from https://github.com/apps/renovate. docs/deploy.md has the detail.",
  );
  lines.push(
    "",
    `Next: run \`${RUN} finish\` to remove the setup files. Building what the brief names comes after that.`,
  );
  return lines;
}
