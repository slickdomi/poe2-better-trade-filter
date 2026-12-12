import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractModsViewCalls } from "./poe2db/extractModsView.js";
import { POE2DB_MOD_PAGES } from "./poe2db/modPages.js";
import { stripHtml } from "./poe2db/stripHtml.js";
import type { Poe2dbModEntry, Poe2dbPageFile } from "./types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, "../raw-cache/poe2db");

const CONTACT_EMAIL = process.env.CONTACT_EMAIL ?? "set-CONTACT_EMAIL-env-var@example.com";
const USER_AGENT = `Mozilla/5.0 (compatible; poe2-better-trade-filter/0.1; contact: ${CONTACT_EMAIL})`;

interface RawModEntry {
  Name: string;
  Level: string | number;
  ModGenerationTypeID: string | number;
  ModFamilyList: string[];
  DropChance?: string | number;
  str: string;
  spawn_no: string[];
}

function normalizeEntry(e: RawModEntry): Poe2dbModEntry {
  // A mod granting several stats renders one line per stat, separated by
  // <br>. Split before stripping tags, or the lines run together.
  const lines = String(e.str ?? "")
    .split(/<br\s*\/?>/i)
    .map(stripHtml)
    .filter(Boolean);
  return {
    // Essence pools put a whole <a><img>Essence name</a> link here.
    name: stripHtml(String(e.Name ?? "")),
    level: Number(e.Level),
    modGenerationTypeId: Number(e.ModGenerationTypeID),
    modFamily: e.ModFamilyList ?? [],
    text: lines.join(" "),
    lines,
    weight: Number(e.DropChance ?? 0),
    spawnTags: e.spawn_no ?? [],
  };
}

/** `config` maps each pool to its tab title, some wrapped in a tooltip span whose `title` attribute holds a whole HTML snippet — drop the attribute, keep the visible text. */
function poolTitles(config: unknown): Record<string, string> {
  const titles: Record<string, string> = {};
  if (!config || typeof config !== "object") return titles;
  for (const [pool, value] of Object.entries(config as Record<string, { title?: unknown }>)) {
    const title = stripHtml(String(value?.title ?? "").replace(/\stitle="[^"]*"/g, ""));
    if (title) titles[pool] = title;
  }
  return titles;
}

/**
 * The base types a page lists, as `<a class="whiteitem {ItemClass}">Name</a>`
 * (class name without spaces: "TwoHandSword"). Other item links on the page
 * (a Traps page also links a Soul Core) carry a different class.
 */
function baseNames(html: string, itemClassCode: string): string[] {
  const wanted = itemClassCode.replace(/\s+/g, "");
  const names = new Set<string>();
  for (const m of html.matchAll(/<a class="whiteitem ([^"]+)"[^>]*>([^<]+)<\/a>/g)) {
    if (m[1].trim() === wanted) names.add(stripHtml(m[2]));
  }
  return [...names].sort();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** poe2db.tw has no formal API — this pulls the same `new ModsView({...})` JSON blob a browser would render into the "Modifiers Calc" tab, per page. See src/poe2db/extractModsView.ts for how. */
async function scrapeOne(itemClass: string, slug: string): Promise<void> {
  const url = `https://poe2db.tw/us/${slug}`;
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`);
  const html = await res.text();

  const calls = extractModsViewCalls(html) as Record<string, unknown>[];
  if (calls.length === 0) throw new Error(`${url}: no ModsView data on the page (layout changed?)`);
  const data = calls[0];

  const pools: Record<string, Poe2dbModEntry[]> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!Array.isArray(value) || value.length === 0) continue;
    const first = value[0];
    if (!first || typeof first !== "object" || !("Name" in first)) continue; // skip non-mod-pool fields (baseitem, config, gen, opt, ...)
    pools[key] = (value as RawModEntry[]).map(normalizeEntry);
  }
  if (!pools.normal?.length) throw new Error(`${url}: page has no "normal" mod pool (layout changed?)`);

  const baseItem = data.baseitem as { cn?: unknown } | undefined;
  const output: Poe2dbPageFile = {
    itemClass,
    slug,
    fetchedAt: new Date().toISOString(),
    pools,
    poolTitles: poolTitles(data.config),
    baseNames: baseNames(html, String(baseItem?.cn ?? itemClass)),
  };

  await writeFile(path.join(OUT_DIR, `${slug}.json`), JSON.stringify(output), "utf8");
  const poolSummary = Object.entries(pools)
    .map(([k, v]) => `${k}:${v.length}`)
    .join(" ");
  console.log(`  ${itemClass} (${slug}) -> ${poolSummary} | ${output.baseNames!.length} bases`);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const pages = Object.entries(POE2DB_MOD_PAGES).flatMap(([itemClass, slugs]) => slugs.map((slug) => [itemClass, slug]));
  console.log(`scraping ${pages.length} modifier pages from poe2db.tw...`);
  const failed: string[] = [];
  for (const [itemClass, slug] of pages) {
    try {
      await scrapeOne(itemClass, slug);
    } catch (err) {
      failed.push(slug);
      console.error(`  FAILED ${itemClass} (${slug}):`, err instanceof Error ? err.message : err);
    }
    await delay(500); // polite pacing, one request per half-second
  }
  console.log(`done. Output in ${OUT_DIR}`);
  // poe2db is the main mod source for these classes now (see parse.ts), so a
  // missing page would quietly shrink filters.json. Stop the `npm run fetch`
  // chain instead, leaving the last good filters.json in place.
  if (failed.length > 0) {
    console.error(`${failed.length} page(s) failed: ${failed.join(", ")} — not continuing.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
