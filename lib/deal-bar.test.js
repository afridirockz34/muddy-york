import { describe, it, expect } from "vitest";
import { page, dealBar, DEAL } from "./site-shell.js";

describe("limited-time offer bar", () => {
  const before = Date.parse(DEAL.ends) - 1000, after = Date.parse(DEAL.ends);
  it("shows the code until it expires, then is left out", () => {
    expect(dealBar("", before)).toContain(DEAL.code);
    expect(dealBar("", after)).toBe("");
  });
  it("starts hidden, and keeps the river for people coming from a river page", () => {
    expect(dealBar("Credit River", before)).toMatch(/id="deal-bar"[^>]* hidden>/);
    expect(dealBar("Credit River", before)).toContain('href="/?join&subscribe&find=Credit%20River"');
  });
  it("sits above the menu on every page built with the shared shell", () => {
    if (Date.now() >= after) return;
    const h = page({ title: "t", description: "d", canonical: "https://x/", body: "<p>x</p>" });
    expect(h.indexOf('id="deal-bar"')).toBeGreaterThan(0);
    expect(h.indexOf('id="deal-bar"')).toBeLessThan(h.indexOf('<header class="nav">'));
  });
});
