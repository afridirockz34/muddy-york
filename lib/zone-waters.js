// The best-known waters in a fisheries management zone, from the zone's own
// official regulations entries: the lakes, rivers and bays its waterbody
// exceptions and sanctuaries are about, ranked by how many entries each has.
// Only each entry's own water counts, not every water its text mentions
// ("tributaries of Lake Erie" is not Lake Erie). Used to make each zone page's
// description name water people recognise.
const WATER = /^(?:(?:Lake|Lac)\s+[A-Z][\w'.-]*(?:\s+[A-Z][\w'.-]*)?|(?:[A-Z][\w'.-]*\s){1,3}(?:Lake|River|Bay|Creek|Sound))$/;
const clean = (name) => String(name || "").replace(/\(.*$/, "").replace(/[,.;:]+\s*$/, "").replace(/\s+/g, " ").trim();

export function zoneWaters(p, max = 3) {
  const names = [...((p && p.waterbody) || []).map((w) => w.name),
    ...((p && p.sanctuaries) || []).flatMap((x) => (x.waters || []).map((w) => w.name))].map(clean);
  const n = new Map();
  for (const k of names) if (WATER.test(k) && !/^(All|The)\b/.test(k)) n.set(k, (n.get(k) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k]) => k);
}

const named = (w) => (/River$/.test(w) ? `the ${w}` : w);
const list = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

// A zone page's meta description, 160 characters at most.
export function zoneMeta(z, p) {
  const tail = " Checked against ontario.ca twice a day.";
  const waters = zoneWaters(p, 3);
  for (let k = waters.length; k > 0; k--) {
    const d = `FMZ ${z} seasons, limits and sanctuaries for ${list(waters.slice(0, k).map(named))} and the rest of Zone ${z}.${tail}`;
    if (d.length <= 160) return d;
  }
  const species = ((p && p.zoneWide) || []).filter((x) => x.season || x.limits).length;
  return `FMZ ${z} seasons and limits for all ${species} species the regulations list for Zone ${z}, and which are open today.${tail}`;
}
