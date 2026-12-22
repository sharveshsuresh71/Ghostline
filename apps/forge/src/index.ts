/**
 * Forge runtime entry point. Binds the platform pieces: Forge SQL (storage), the native Jira request
 * transport (@forge/api) and the resolver functions declared in manifest.yml.
 *
 * STATUS: NOT verified in the Forge runtime. It requires an installed app. The logic it calls is tested in
 * tests/handlers.test.ts against SQLite and a fake Jira site.
 */
import api, { route } from "@forge/api";
import sql from "@forge/sql";
import Resolver from "@forge/resolver";
import { createForgeSqlClient, SqlRepository, runMigrations, type SqlParam } from "@ghostline/storage";
import { HttpClient, JiraClient, forgeTransport, type ForgeProductRequest } from "@ghostline/connectors";
import { createHandlers, type ResolverContext } from "./resolvers/handlers.js";

/** Forge SQL executor: placeholders are "?" as the repository emits them. */
async function executeSql(query: string, params: readonly SqlParam[]) {
  const stmt = sql.prepare(query);
  const bound = params.length > 0 ? stmt.bindParams(...params) : stmt;
  const result = await bound.execute();
  // The Forge SQL result type does not declare affectedRows for every statement kind; read it defensively.
  const affected = (result as unknown as { affectedRows?: number }).affectedRows;
  return { rows: result.rows as Record<string, unknown>[] | undefined, affectedRows: affected };
}

/** Native Forge request to Jira. Forge supplies authentication; the app never holds credentials. */
const requestJira: ForgeProductRequest = (path, init) =>
  api.asUser().requestJira(route(Object.assign([path], { raw: [path] }) as unknown as TemplateStringsArray), init);

let initialised: Promise<SqlRepository> | undefined;
function repository(): Promise<SqlRepository> {
  initialised ??= (async () => {
    const repo = new SqlRepository(createForgeSqlClient(executeSql));
    await runMigrations(repo as unknown as Parameters<typeof runMigrations>[0]);
    return repo;
  })();
  return initialised;
}

const jira = new JiraClient(
  new HttpClient({
    baseUrl: "https://forge-site.invalid",
    authHeader: "Forge-managed",
    transport: forgeTransport(requestJira),
  }),
);

const handlers = (repo: SqlRepository) => createHandlers({ repo, jira });

const resolver = new Resolver();
resolver.define("overview", async ({ context }) => handlers(await repository()).overview(context as ResolverContext));
resolver.define("listFindings", async ({ context }) => handlers(await repository()).listFindings(context as ResolverContext));
resolver.define("getFinding", async ({ payload, context }) =>
  handlers(await repository()).getFinding(context as ResolverContext, payload as { id: string }),
);
resolver.define("scanProject", async ({ payload, context }) =>
  handlers(await repository()).scanProject(context as ResolverContext, payload as { projectKey: string }),
);

export const handler = resolver.getDefinitions();
