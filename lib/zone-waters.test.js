import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { zoneWaters, zoneMeta } from "./zone-waters.js";

const snap = JSON.parse(fs.readFileSync(new URL("../backend/src/data/regs-zones.json", import.meta.url), "utf8"));

describe("zone page descriptions", () => {
  it("names waters each zone's own entries are about, not ones they only mention", () => {
    expect(zoneWaters(snap.zones["11"])).toContain("Lake Nipissing");
    expect(zoneWaters(snap.zones["16"])).toEqual(expect.arrayContaining(["Grand River"]));
    expect(zoneWaters(snap.zones["16"])).not.toContain("Lake Erie"); // only "tributaries of Lake Erie" there
  });
  it("gives all twenty zones a distinct description of 160 characters or less, with no year", () => {
    const all = Array.from({ length: 20 }, (_, i) => zoneMeta(i + 1, snap.zones[String(i + 1)]));
    expect(new Set(all).size).toBe(20);
    for (const d of all) { expect(d.length).toBeLessThanOrEqual(160); expect(d).not.toMatch(/\b20\d\d\b/); }
  });
  it("falls back to the zone's species count when no water is named", () => {
    expect(zoneMeta(1, { zoneWide: [{ species: "Walleye", season: "open all year" }] })).toMatch(/^FMZ 1 seasons and limits for all 1 species/);
  });
});
