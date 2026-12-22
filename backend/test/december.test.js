import { describe, it, expect } from "vitest";
import { summaryYear, summaryEffective } from "../src/regs/sync.js";
import { runText } from "../../marketing/seo-pages.mjs";

describe("regulations year in force", () => {
  it("reads the year from ontario.ca's summary page, or nothing", () => {
    expect(summaryYear('<h2>2026 updates for anglers</h2>')).toBe(2026);
    expect(summaryYear('<a href="/files/mnr-2027-fishing-regulations-summary-en.pdf">')).toBe(2027);
    expect(summaryYear("<p>Fishing regulations</p>")).toBe(null);
    // ontario.ca's metadata still says 2023; the visible text says 2027.
    const page = '<meta name="description" content="Effective January 1, 2023."><script>"Effective January 1, 2023"</script><p>each fishing zone. <b>Effective</b> January 1, 2027.</p>';
    expect(summaryEffective(page, 2027)).toBe("2027-01-01");
    expect(summaryEffective("<p>Effective January 1, 2023.</p>", 2027)).toBe(null);
    expect(summaryEffective("<p>no date</p>", 2027)).toBe(null);
  });
});

describe("run status written into the page", () => {
  it("dates every line from the data and falls back to the season sentence", () => {
    expect(runText(null)).toBe("The run usually starts in late August and is mostly over by mid October.");
    expect(runText({ checkedAt: "2026-12-11T15:00:00Z" })).toBe("No sightings reported in the 7 days to December 11, 2026. The run usually starts in late August and is mostly over by mid October.");
    expect(runText({ state: "moving", reports7: 3, lastReportAt: "2026-09-20T12:00:00Z", checkedAt: "2026-09-21T12:00:00Z" }))
      .toBe("Fish moving upstream: 3 member sightings in the last 7 days, the latest on September 20, 2026.");
  });
});
