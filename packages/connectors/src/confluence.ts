import { ConnectorError, malformed } from "./errors.js";
import type { HttpClient } from "./http-client.js";

const MAX_PAGES = 1000;
const API_PREFIX = "/wiki/api/v2/";

export interface ConfluencePage {
  id: string;
  title: string;
  /** Page lifecycle status as Confluence reports it (for example "current"). This is not an approval status. */
  status: string;
  spaceId: string;
  versionNumber: number;
  versionCreatedAt: Date;
  webuiPath?: string;
}

export interface ConfluenceVersion {
  number: number;
  createdAt: Date;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, where: string): string => {
  if (typeof v !== "string") throw malformed(where);
  return v;
};

function mapPage(raw: unknown): ConfluencePage {
  if (!isObj(raw)) throw malformed("page");
  const version = raw["version"];
  if (!isObj(version) || typeof version["number"] !== "number") throw malformed("page.version");
  const links = isObj(raw["_links"]) ? raw["_links"] : undefined;
  const webui = links && typeof links["webui"] === "string" ? links["webui"] : undefined;
  const createdAt = new Date(str(version["createdAt"], "version.createdAt"));
  if (Number.isNaN(createdAt.getTime())) throw malformed("version.createdAt");
  return {
    id: str(raw["id"], "page.id"),
    title: str(raw["title"], "page.title"),
    status: str(raw["status"], "page.status"),
    spaceId: str(raw["spaceId"], "page.spaceId"),
    versionNumber: version["number"] as number,
    versionCreatedAt: createdAt,
    ...(webui !== undefined ? { webuiPath: webui } : {}),
  };
}

/**
 * Splits a server-supplied "next" link into a path and query. Only links under the v2 API prefix are
 * followed, so pagination cannot be used to reach another endpoint.
 */
function nextTarget(links: unknown): { path: string; query: Record<string, string> } | undefined {
  if (!isObj(links) || typeof links["next"] !== "string") return undefined;
  const next = links["next"];
  if (!next.startsWith(API_PREFIX)) throw malformed("pagination link");
  const url = new URL(next, "https://placeholder.invalid");
  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    query[k] = v;
  });
  return { path: url.pathname, query };
}

/**
 * Confluence Cloud REST v2 client. Permission-denied and missing pages both come back as null.
 * Edit history and labels are optional: when they are not permitted, the page is still returned and the
 * unavailable part is null.
 */
export class ConfluenceClient {
  constructor(private readonly http: HttpClient) {}

  async getPage(id: string): Promise<ConfluencePage | null> {
    try {
      const json = await this.http.request("GET", `/wiki/api/v2/pages/${encodeURIComponent(id)}`, { idempotent: true });
      return mapPage(json);
    } catch (err) {
      if (err instanceof ConnectorError && (err.kind === "FORBIDDEN" || err.kind === "NOT_FOUND")) return null;
      throw err;
    }
  }

  /** Labels for a page, or null when the user may not see them. */
  async listLabels(id: string): Promise<string[] | null> {
    return this.paginate(`/wiki/api/v2/pages/${encodeURIComponent(id)}/labels`, {}, (r) => str(r["name"], "label.name"), true);
  }

  /** Edit history, or null when the user may not see it. */
  async listVersions(id: string): Promise<ConfluenceVersion[] | null> {
    return this.paginate(
      `/wiki/api/v2/pages/${encodeURIComponent(id)}/versions`,
      {},
      (r) => {
        if (typeof r["number"] !== "number") throw malformed("version.number");
        const createdAt = new Date(str(r["createdAt"], "version.createdAt"));
        if (Number.isNaN(createdAt.getTime())) throw malformed("version.createdAt");
        return { number: r["number"], createdAt };
      },
      true,
    );
  }

  /** Pages in a space. A permission failure fails the whole call rather than returning a partial list. */
  async listPages(spaceId: string): Promise<ConfluencePage[]> {
    const out: ConfluencePage[] = [];
    let path = "/wiki/api/v2/pages";
    let query: Record<string, string> = { "space-id": spaceId, limit: "100" };
    for (let page = 0; page < MAX_PAGES; page++) {
      const json = await this.http.request("GET", path, { query, idempotent: true });
      if (!isObj(json) || !Array.isArray(json["results"])) throw malformed("page list");
      for (const r of json["results"]) out.push(mapPage(r));
      const next = nextTarget(json["_links"]);
      if (!next) return out;
      path = next.path;
      query = next.query;
    }
    throw malformed("page pagination limit");
  }

  private async paginate<T>(
    startPath: string,
    startQuery: Record<string, string>,
    map: (r: Record<string, unknown>) => T,
    permissionAsNull: boolean,
  ): Promise<T[] | null> {
    const out: T[] = [];
    let path = startPath;
    let query: Record<string, string> = { ...startQuery, limit: "100" };
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const json = await this.http.request("GET", path, { query, idempotent: true });
        if (!isObj(json) || !Array.isArray(json["results"])) throw malformed("results");
        for (const r of json["results"]) {
          if (!isObj(r)) throw malformed("result item");
          out.push(map(r));
        }
        const next = nextTarget(json["_links"]);
        if (!next) return out;
        path = next.path;
        query = next.query;
      }
      throw malformed("pagination limit");
    } catch (err) {
      if (permissionAsNull && err instanceof ConnectorError && (err.kind === "FORBIDDEN" || err.kind === "NOT_FOUND")) return null;
      throw err;
    }
  }
}
