import { describe, it, expect } from "vitest";
import { safeHref } from "../src/lib/security";

describe("untrusted source URLs", () => {
  it("allows https and http", () => {
    expect(safeHref("https://example.atlassian.net/browse/OPS-8")).toBe("https://example.atlassian.net/browse/OPS-8");
    expect(safeHref("http://localhost:8080/x")).toBe("http://localhost:8080/x");
  });
  it("refuses javascript: and data: schemes", () => {
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(safeHref("vbscript:msgbox(1)")).toBeUndefined();
  });
  it("refuses URLs that embed credentials", () => {
    expect(safeHref("https://user:secret@example.com/")).toBeUndefined();
  });
  it("refuses malformed and empty values", () => {
    expect(safeHref("not a url")).toBeUndefined();
    expect(safeHref("")).toBeUndefined();
    expect(safeHref(undefined)).toBeUndefined();
  });
});
