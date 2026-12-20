// The tasks that the script can't do itself, with the text that the agent relays. Each task says
// when it applies, how the script sees that it's done, and one instruction with a link for the
// person. A task that the agent can do with the right tool also says how. Every task comes in one
// block before the script's own work.
import {
  accessUsed,
  accountId,
  accountLabel,
  apiTokenLink,
  apiTokenName,
  apiTokenPermissions,
  customDomain,
  devPort,
  host,
  signIn,
  workersSubdomain,
  zoneFor,
} from "./derive.ts";
import type { Context, TaskId } from "./types.ts";

/** Everything the script knows about one person task. */
export type TaskSpec = {
  id: TaskId;
  title: string;
  applies: (ctx: Context) => boolean;
  done: (ctx: Context) => boolean;
  instruction: (ctx: Context) => string[];
  link: (ctx: Context) => string;
  detection: (ctx: Context) => string;
  /**
   * For a task that the agent can do itself with the right tool: one line per tool, each naming
   * the tool and how to do the task with it. The agent relays `instruction` when it has none.
   */
  agent?: (ctx: Context) => string[];
};

const CF_SCOPES = "account:read user:read access:read access:write offline";

function hasKeys(ctx: Context, keys: string[]): boolean {
  return keys.every((key) => ctx.repo.devVars[key] === true);
}

function githubAppsUrl(ctx: Context): string {
  const { owner } = ctx.repo.origin;
  return ctx.facts.github !== null && ctx.facts.github.login.toLowerCase() !== owner.toLowerCase()
    ? `https://github.com/organizations/${owner}/settings/applications/new`
    : "https://github.com/settings/applications/new";
}

// The zone that the token's Workers Routes permission covers, for a project on a custom domain.
function tokenZone(ctx: Context): string | undefined {
  const hostname = host(ctx);
  return customDomain(ctx.answers) && hostname !== undefined
    ? zoneFor(ctx, hostname)?.name
    : undefined;
}

// The dashboard's names for the permission groups that the token link fills in.
const PERMISSION_NAMES: Record<string, string> = {
  workers_scripts: "Workers Scripts",
  workers_kv_storage: "Workers KV Storage",
  d1: "D1",
  account_settings: "Account Settings",
  workers_routes: "Workers Routes",
};

function permissionName(permission: { key: string; type: string }): string {
  return `${PERMISSION_NAMES[permission.key] ?? permission.key} ${permission.type === "edit" ? "Edit" : "Read"}`;
}

// The token's permissions in words, such as "Workers Scripts Edit and Account Settings Read on
// that account", for a tool that creates the token without the link.
function tokenPermissions(ctx: Context): string {
  const permissions = apiTokenPermissions(ctx.answers);
  const words = permissions
    .filter((permission) => permission.key !== "workers_routes")
    .map(permissionName);
  const last = words.pop() ?? "";
  const list =
    words.length === 0 ? last : `${words.join(", ")}${words.length > 1 ? "," : ""} and ${last}`;
  const zone = tokenZone(ctx);
  const routes = permissions.some((permission) => permission.key === "workers_routes");
  return (
    `${list} on that account` +
    (routes && zone !== undefined ? `, and Workers Routes Edit on the zone ${zone}` : "")
  );
}

/** Every person task, in the order the planner presents them. */
export const TASKS: TaskSpec[] = [
  {
    id: "login-github",
    title: "Sign in to the GitHub CLI.",
    applies: () => true,
    done: (ctx) => ctx.facts.github !== null,
    instruction: () => ["Run `gh auth login` in your terminal and follow its prompts."],
    link: () => "https://cli.github.com/manual/gh_auth_login",
    detection: () => "`gh auth status` reports a signed-in account.",
  },
  {
    id: "login-wrangler",
    title: "Sign in to Wrangler.",
    applies: () => true,
    done: (ctx) => ctx.facts.wrangler !== null,
    instruction: () => [
      `In your terminal, in the project folder, run \`pnpm exec wrangler login\` and approve the request in your browser.`,
    ],
    link: () => "https://developers.cloudflare.com/workers/wrangler/commands/#login",
    detection: () => "`wrangler whoami` lists at least one account.",
  },
  {
    id: "login-cf",
    title: "Sign in to the Cloudflare CLI.",
    applies: (ctx) => accessUsed(ctx.answers),
    done: (ctx) => {
      const id = accountId(ctx);
      return ctx.facts.cf !== null && (id === undefined || ctx.facts.cf.accountIds.includes(id));
    },
    instruction: (ctx) =>
      ctx.facts.cf === null
        ? [
            `In your terminal, in the project folder, run \`pnpm exec cf auth login --scopes ${CF_SCOPES}\` and approve the request for the account ${accountLabel(ctx)} within 5 minutes.`,
          ]
        : [
            `The Cloudflare CLI is signed in, but not to the account ${accountLabel(ctx)}, which Wrangler uses. In the project folder, run \`pnpm exec cf auth login --force --scopes ${CF_SCOPES}\` and approve the request for that account.`,
          ],
    link: () => "https://developers.cloudflare.com/cf/get-started/",
    detection: (ctx) =>
      `\`cf auth whoami\` lists the account ${accountLabel(ctx)}, the same one that Wrangler uses.`,
  },
  {
    id: "zero-trust-org",
    title: "Create a Zero Trust organization.",
    applies: (ctx) => accessUsed(ctx.answers),
    done: (ctx) => ctx.facts.accessOrganization !== null,
    instruction: (ctx) => [
      `Open the Cloudflare One dashboard, pick the account ${accountLabel(ctx)}, choose a team name, and finish the onboarding with the Free plan.`,
    ],
    link: () => "https://one.dash.cloudflare.com/",
    detection: () =>
      "The script reads the account's Zero Trust organization instead of getting a not found answer.",
  },
  {
    id: "github-oauth-app",
    title: "Create the GitHub OAuth app and put its client ID and secret in .dev.vars.",
    applies: (ctx) => signIn(ctx.answers) === "github",
    done: (ctx) =>
      hasKeys(ctx, ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]) &&
      ctx.facts.githubOAuth.production === true,
    instruction: (ctx) => {
      const hostname = host(ctx) ?? "<host>";
      const lines =
        ctx.facts.githubOAuth.production === false
          ? [
              "GitHub rejected the client ID and secret in `.dev.vars`. Generate a new client secret and replace both values.",
            ]
          : [];
      if (lines.length === 0 && (ctx.facts.workerSecrets ?? []).includes("GITHUB_CLIENT_ID")) {
        // A fresh clone has no `.dev.vars`, but the Worker already uses an OAuth app.
        return [
          "The Worker already has a GitHub OAuth app from an earlier run, so don't register another one. Open the existing app, select Generate a new client secret, and write its client ID and the new secret into `.dev.vars` in the project folder as `GITHUB_CLIENT_ID=<client ID>` and `GITHUB_CLIENT_SECRET=<client secret>`. The script uploads the new secret. Don't paste them into the conversation.",
        ];
      }
      return [
        ...lines,
        `Register a GitHub OAuth app named "${ctx.answers["display-name"] ?? ctx.repo.origin.name}" with the homepage URL https://${hostname} and two callback URLs, https://${hostname}/callback and http://localhost:${String(devPort(ctx.repo.origin.name))}/callback, with wildcard matching off. Then select Generate a new client secret, and write both values into \`.dev.vars\` in the project folder as \`GITHUB_CLIENT_ID=<client ID>\` and \`GITHUB_CLIENT_SECRET=<client secret>\`, each on its own line. Don't paste them into the conversation.`,
      ];
    },
    link: githubAppsUrl,
    detection: () =>
      "`.dev.vars` holds both values, and GitHub accepts the pair when the script checks it.",
  },
  {
    id: "github-oauth-app-previews",
    title: "Create the GitHub OAuth app for Previews and put its values in .dev.vars.",
    applies: (ctx) => signIn(ctx.answers) === "github" && ctx.answers["oauth-previews"] === "yes",
    done: (ctx) =>
      hasKeys(ctx, ["PREVIEW_GITHUB_CLIENT_ID", "PREVIEW_GITHUB_CLIENT_SECRET"]) &&
      ctx.facts.githubOAuth.preview === true,
    instruction: (ctx) => {
      const subdomain = workersSubdomain(ctx) ?? "<subdomain>";
      const lines =
        ctx.facts.githubOAuth.preview === false
          ? [
              "GitHub rejected the Preview client ID and secret in `.dev.vars`. Generate a new client secret and replace both values.",
            ]
          : [];
      if (lines.length === 0 && ctx.facts.previewSecrets.includes("GITHUB_CLIENT_ID")) {
        return [
          "The Preview base config already has a GitHub OAuth app from an earlier run, so don't register another one. Open the existing Previews app, generate a new client secret, and write its client ID and the new secret into `.dev.vars` as `PREVIEW_GITHUB_CLIENT_ID=<client ID>` and `PREVIEW_GITHUB_CLIENT_SECRET=<client secret>`.",
        ];
      }
      return [
        ...lines,
        `Register a second GitHub OAuth app, used only by Previews, named "${ctx.answers["display-name"] ?? ctx.repo.origin.name} Previews" with the callback URL https://${subdomain}.workers.dev/callback and wildcard matching on. Wildcard matching lets any Worker on that subdomain receive sign-in codes for this app, which is why it's separate from production. Generate a client secret, and write both values into \`.dev.vars\` as \`PREVIEW_GITHUB_CLIENT_ID=<client ID>\` and \`PREVIEW_GITHUB_CLIENT_SECRET=<client secret>\`.`,
      ];
    },
    link: githubAppsUrl,
    detection: () =>
      "`.dev.vars` holds both Preview values, and GitHub accepts the pair when the script checks it.",
  },
  {
    id: "cloudflare-api-token",
    title: "Create the Cloudflare API token for GitHub Actions and save it in a file.",
    applies: () => true,
    done: (ctx) => ctx.facts.apiToken.saved && ctx.facts.apiToken.valid === true,
    instruction: (ctx) => {
      const zone = tokenZone(ctx);
      const lines =
        ctx.facts.apiToken.saved && ctx.facts.apiToken.valid === false
          ? [
              "Cloudflare rejected the token in the file. Create a new token and replace the file's contents.",
            ]
          : ctx.facts.githubSecrets.includes("CLOUDFLARE_API_TOKEN")
            ? [
                "The repository already has a CLOUDFLARE_API_TOKEN secret from an earlier run, but its token file is gone. A new token replaces the old one in GitHub, and you can delete the old token in the dashboard afterward.",
              ]
            : [];
      return [
        ...lines,
        `Open the link, which fills in the permissions, and pick the account ${accountLabel(ctx)}. Scope the account permissions to that account` +
          (zone === undefined ? "" : ` and the Workers Routes permission to the zone ${zone}`) +
          `. Create the token, then save it as the only contents of the file ${ctx.repo.apiTokenFile}, which is outside the repository. Create the folder if it's missing. Don't paste the token into the conversation.`,
      ];
    },
    agent: (ctx) => {
      const zone = tokenZone(ctx);
      const file = ctx.repo.apiTokenFile;
      const id = accountId(ctx);
      const env = id === undefined ? "" : `CLOUDFLARE_ACCOUNT_ID=${id} `;
      return [
        `Use the first of these tools that you have. Write the token as the only contents of the file ${file}, which is outside the repository, and create the folder if it's missing. The token value never enters the conversation, so don't print it, and don't let a tool return it to you.`,
        `- A Cloudflare connector or API tool whose login has the Account API Tokens Write permission: create an account API token named "${apiTokenName(ctx)}" in the account ${accountLabel(ctx)}, with ${tokenPermissions(ctx)}. These are the permissions that the link fills in. In the same call that creates the token, have the tool write the value to a place that the shell can read, such as a key in a temporary KV namespace. Copy it into the file in the project folder with \`${env}pnpm exec wrangler kv key get <key> --namespace-id <namespace ID> --remote > ${file}\`, then delete the temporary namespace.`,
        `- A browser tool that's signed in to the Cloudflare dashboard: open the link, pick the account ${accountLabel(ctx)}, scope the account permissions to that account` +
          (zone === undefined ? "" : ` and the Workers Routes permission to the zone ${zone}`) +
          `, and create the token. Click the page's **Copy** button, then write the clipboard straight into the file from the shell, such as with \`pbpaste > ${file}\` on macOS. Don't take a screenshot or read the page while the token is on screen. Clear the clipboard afterward.`,
      ];
    },
    link: apiTokenLink,
    detection: (ctx) =>
      `The file ${ctx.repo.apiTokenFile} exists, and Cloudflare's token verification accepts the token in it.`,
  },
  {
    id: "new-name",
    title: "Start again with another project name.",
    applies: (ctx) => ctx.answers["existing-resources"] === "something-else",
    done: () => false,
    instruction: (ctx) => [
      `Resources named after ${ctx.repo.origin.name} already exist in the account and belong to something else, so setup won't use this name. Create a new repository from the template with another name, as SETUP.md describes, and run setup there. This repository can be deleted.`,
    ],
    link: () => "https://github.com/mckalexee/cloudflare-starter/blob/main/SETUP.md",
    detection: () => "It doesn't. Setup continues in the new repository.",
  },
];

/** Looks up a task by ID. */
export function task(id: TaskId): TaskSpec {
  const spec = TASKS.find((candidate) => candidate.id === id);
  if (spec === undefined) {
    throw new Error(`Unknown task ${id}.`);
  }
  return spec;
}
