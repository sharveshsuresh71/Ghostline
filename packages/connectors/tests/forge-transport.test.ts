import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { HttpClient, JiraClient, forgeTransport, type ConnectorError, type ForgeProductRequest } from "../src/index.js";
import { FakeJiraSite } from "./fake-sites.js";

const site = new FakeJiraSite();
beforeAll(() => site.start());
afterAll(() => site.stop());

function response(status: number, body: string, headers: Record<string, string> = {}) {
  return { status, headers, text: async () => body };
}

describe("Forge-native transport", () => {
  it("sends a relative path to the platform request helper and never forwards Authorization", async () => {
    const calls: { path: string; headers: Record<string, string> }[] = [];
    const requestProduct: ForgeProductRequest = async (path, init) => {
      calls.push({ path, headers: init.headers });
      return response(200, "{}", { "Content-Type": "application/json" });
    };
    const transport = forgeTransport(requestProduct);
    await transport({
      method: "GET",
      url: "https://example.atlassian.net/rest/api/3/issue/OPS-8?fields=summary",
      headers: { Authorization: "Basic secret", Accept: "application/json" },
      timeoutMs: 1000,
    });
    expect(calls[0]?.path).toBe("/rest/api/3/issue/OPS-8?fields=summary");
    expect(calls[0]?.headers["Authorization"]).toBeUndefined();
    expect(Object.keys(calls[0]!.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
  });

  it("maps status, headers and body from the platform response", async () => {
    const transport = forgeTransport(async () => response(429, "", { "Retry-After": "2" }));
    const res = await transport({ method: "GET", url: "https://x.atlassian.net/rest/api/3/myself", headers: {}, timeoutMs: 1000 });
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBe("2");
  });

  it("a failing platform call is reported as NETWORK, without the underlying message", async () => {
    const transport = forgeTransport(async () => {
      throw new Error("internal stack detail /secret/path");
    });
    const err = (await transport({ method: "GET", url: "https://x.atlassian.net/rest/api/3/myself", headers: {}, timeoutMs: 1000 }).catch(
      (e: unknown) => e,
    )) as ConnectorError;
    expect(err.kind).toBe("NETWORK");
    expect(err.message).not.toMatch(/secret|stack/);
  });

  it("the Jira client works end to end through the Forge transport", async () => {
    site.issues.clear();
    site.addIssue({
      id: "10001",
      key: "OPS-8",
      projectId: "10010",
      projectKey: "OPS",
      summary: "s",
      statusName: "In Progress",
      statusCategory: "indeterminate",
      updated: "2026-12-10T09:00:00.000+0000",
      assignee: null,
      links: [],
      comments: [],
    });
    const seenPaths: string[] = [];
    // Stand-in for the platform: forwards to the fake site, as Forge would route to the real site.
    const requestProduct: ForgeProductRequest = async (path, init) => {
      seenPaths.push(path);
      const r = await fetch(site.baseUrl + path, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}) });
      return { status: r.status, headers: Object.fromEntries(r.headers.entries()), text: () => r.text() };
    };
    const client = new JiraClient(
      new HttpClient({
        baseUrl: "https://example.atlassian.net",
        authHeader: "Forge-managed",
        transport: forgeTransport(requestProduct),
        sleep: async () => undefined,
      }),
    );
    const issue = await client.getIssue("OPS-8");
    expect(issue?.key).toBe("OPS-8");
    expect(seenPaths.some((p) => p.startsWith("/rest/api/3/issue/OPS-8"))).toBe(true);
  });
});
