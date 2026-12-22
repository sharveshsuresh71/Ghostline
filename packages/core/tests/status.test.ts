import { describe, it, expect } from "vitest";
import { canTransition, assertTransition, InvalidTransitionError } from "../src/index.js";

describe("finding status transitions", () => {
  it("allows OPEN -> NEEDS_RECHECK (stale evidence)", () => {
    expect(canTransition("OPEN", "NEEDS_RECHECK")).toBe(true);
  });
  it("allows reopening a RESOLVED finding only to NEEDS_RECHECK", () => {
    expect(canTransition("RESOLVED", "NEEDS_RECHECK")).toBe(true);
    expect(canTransition("RESOLVED", "OPEN")).toBe(false);
  });
  it("rejects self-transitions", () => {
    expect(canTransition("OPEN", "OPEN")).toBe(false);
  });
  it("throws InvalidTransitionError for disallowed moves", () => {
    expect(() => assertTransition("DISMISSED", "CONFIRMED")).toThrow(InvalidTransitionError);
  });
});
