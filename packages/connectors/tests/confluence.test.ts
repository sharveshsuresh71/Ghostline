import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { HttpClient, ConfluenceClient, type ConnectorError } from "../src/index.js";
import { FakeConfluenceSite } from "./fake-sites.js";

const AUTH = "Basic " + Buffer.from("bot@example.com:synthetic-token").toString("base64");
const site = new FakeConfluenceSite();
const noSleep = async () => undefined;
const client = (opts: { timeoutMs?: number; maxRetries?: number } = {}) =>
  new ConfluenceClient(new HttpClient({ baseUrl: site.baseUrl, authHeader: AUTH, sleep: noSleep, ...opts }));

const page = (id: string, over: Partial<Parameters<FakeConfluenceSite["addPage"]>[0]> = {}) => ({
  id,
  title: `Runbook ${id}`,
  status: "current",
  spaceId: "S1",
  versionNumber: 3,
  versionCreatedAt: "2026-12-09T08:00:00.000Z",
  labels: ["required-doc", "cutover", "ops"],
  versions: [
    { number: 1, createdAt: "2026-12-01T08:00:00.000Z" },
    { number: 2, createdAt: "2026-12-05T08:00:00.000Z" },
    { number: 3, createdAt: "2026-12-09T08:00:00.000Z" },
  ],
  ...over,
});

beforeAll(() => site.start());
afterAll(() => site.stop());
beforeEach(() => {
  site.requests.length = 0;
  site.faults.clear();
  site.pages.clear();
  site.restrictedPages.clear();
  site.restrictedHistory.clear();
  site.addPage(page("p1"));
  site.addPage(page("p2", { title: "Second page" }));
  site.addPage(page("p3", { spaceId: "S2" }));
});

describe("Confluence page retrieval", () => {
  it("returns page metadata, status and version information", async () => {
    const p = await client().getPage("p1");
    expect(p).toMatchObject({ id: "p1", title: "Runbook p1", status: "current", spaceId: "S1", versionNumber: 3 });
    expect(p?.versionCreatedAt.toISOString()).toBe("2026-12-09T08:00:00.000Z");
    expect(p?.webuiPath).toBe("/spaces/S1/pages/p1");
  });

  it("returns null for a missing or restricted page", async () => {
    expect(await client().getPage("nope")).toBeNull();
    site.restrictedPages.add("p1");
    expect(await client().getPage("p1")).toBeNull();
  });

  it("labels are paginated by cursor and fully returned", async () => {
    const labels = await client().listLabels("p1");
    expect(labels).toEqual(["required-doc", "cutover", "ops"]);
    expect(site.count("GET", "/wiki/api/v2/pages/p1/labels")).toBe(2);
  });

  it("edit history is paginated and returned with dates", async () => {
    const versions = await client().listVersions("p1");
    expect(versions?.map((v) => v.number)).toEqual([1, 2, 3]);
    expect(versions?.[0]?.createdAt.toISOString()).toBe("2026-12-01T08:00:00.000Z");
  });

  it("a restricted history returns null while the page itself is still readable", async () => {
    site.restrictedHistory.add("p1");
    expect(await client().listVersions("p1")).toBeNull();
    expect((await client().getPage("p1"))?.id).toBe("p1");
  });

  it("listing pages follows cursor pagination and only returns pages in that space", async () => {
    site.addPage(page("p4"));
    const pages = await client().listPages("S1");
    expect(pages.map((p) => p.id).sort()).toEqual(["p1", "p2", "p4"]);
  });

  it("restricted pages are omitted from a space listing", async () => {
    site.restrictedPages.add("p2");
    const pages = await client().listPages("S1");
    expect(pages.map((p) => p.id)).not.toContain("p2");
  });

  it("a rate-limited read is retried and succeeds", async () => {
    site.fault("GET", "/wiki/api/v2/pages/p1", { kind: "status", status: 429, retryAfter: "0" });
    expect((await client().getPage("p1"))?.id).toBe("p1");
    expect(site.count("GET", "/wiki/api/v2/pages/p1")).toBe(2);
  });

  it("an authentication failure is reported as AUTH and not retried", async () => {
    site.fault("GET", "/wiki/api/v2/pages/p1", { kind: "status", status: 401 });
    const err = (await client()
      .getPage("p1")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("AUTH");
    expect(site.count("GET", "/wiki/api/v2/pages/p1")).toBe(1);
  });

  it("a timeout surfaces as TIMEOUT", async () => {
    site.fault("GET", "/wiki/api/v2/pages/p1", { kind: "delay", ms: 300 }, { kind: "delay", ms: 300 }, { kind: "delay", ms: 300 });
    const err = (await client({ timeoutMs: 40, maxRetries: 1 })
      .getPage("p1")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("TIMEOUT");
  });

  it("a malformed response is classified MALFORMED", async () => {
    site.fault("GET", "/wiki/api/v2/pages/p1", { kind: "malformed" });
    const err = (await client()
      .getPage("p1")
      .catch((e: unknown) => e)) as ConnectorError;
    expect(err.kind).toBe("MALFORMED");
  });

  it("a pagination link outside the v2 API is refused", async () => {
    const evil = page("p9");
    site.addPage({ ...evil, labels: ["a", "b", "c"] });
    // The fake builds next links from its own prefix, so inject a hostile link through a scripted reply.
    const original = site.requests.length;
    expect(original).toBe(0);
    // Check the guard directly through the client's public behaviour on a crafted response.
    const { ConfluenceClient: C } = await import("../src/index.js");
    const stub = new C({ request: async () => ({ results: [], _links: { next: "https://evil.example/steal" } }) } as unknown as HttpClient);
    await expect(stub.listLabels("x")).rejects.toMatchObject({ kind: "MALFORMED" });
  });
});
