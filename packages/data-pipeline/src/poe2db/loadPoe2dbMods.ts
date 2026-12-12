import { readFile } from "node:fs/promises";
import path from "node:path";
import type { TradeStatIndex } from "../matchStatIds.js";
import type { Poe2dbModEntry, Poe2dbPageFile, TierMod } from "../types.js";
import { POE2DB_MOD_PAGES } from "./modPages.js";
import { localityRuleFor, resolvePoe2dbMod } from "./resolvePoe2dbText.js";

/** The pools RePoE has an equivalent of, each mapped onto RePoE's generation_type/domain so parse.ts treats them alike. */
const STANDARD_POOLS = ["normal", "corrupted", "desecrated", "essence", "perfect_essence"];

/**
 * Pools a currency adds as an ordinary prefix/suffix, mostly new with the
 * Conquerors of Wraeclast release: one Conqueror per slot (Thrud's Might on
 * weapons, Vorana's Carnage on helmets, Medved's Tending on body armour,
 * Kolr's Hunt and Katla's Gloom on gloves, Uhtred's Sidereus on boots), plus
 * Liquid Emotions on jewels and Rotmother's Ducat (empty on every page so
 * far). Each gets its own tier ladder, labelled with poe2db's own title for
 * the pool, rather than joining the "Base" ladder it would distort.
 */
const CURRENCY_POOLS = ["destruction", "berserking", "soul", "marksman", "decay", "chronomancy", "liquid", "rotmother"];

/*
 * Left out: breach_* (Genesis Tree, see loadPoe2dbEligibility.ts),
 * corruption_upgrade (RePoE types these "unique", so they still reach
 * uniqueEligibility through RePoE as before), and socketable/bonded (runes
 * and soul cores, their own stat group).
 *
 * "perfect_essence" is poe2db's "Perfect Essence / Alloy" pool: besides
 * the Perfect Essences it holds the Verisium Alloys (Runic Alloy ...
 * The Runefather's Alloy, all tradeable currency), each of which swaps a
 * random mod of a rare for its own guaranteed one. Their mods are kept, but
 * marked (`alloy`), since some only reach an item type that way ("+# to all
 * Attributes" on a dagger, only through Transcendent Alloy).
 */

/**
 * How sure a mod is about the affix slot of its stat, for parse.ts's
 * per-category prefix/suffix: "primary" for a plain mod granting just this
 * stat (normal, desecrated or a currency pool), "fallback" for a hybrid's
 * line or an essence-only mod — used only where no primary one exists, since
 * a prefix hybrid with a Movement Speed line doesn't make Movement Speed a
 * prefix.
 */
export type AffixEvidence = "primary" | "fallback";

export interface Poe2dbMod {
  /** Stable across pages: the same mod listed on Helmets_str and Helmets_int gets the same id. */
  modId: string;
  statId: string;
  /** RePoE-shaped stand-in, fed to parse.ts's tier building. Absent when the line has more than one value ("Adds # to # Physical Damage"), which no single tier range can describe. */
  tierMod?: TierMod;
  /** Prefix or suffix, for a mod that takes an affix slot — kept even without `tierMod`, for the prefix/suffix cap. */
  affixType?: "prefix" | "suffix";
  affixEvidence?: AffixEvidence;
  /** The Verisium Alloy that grants this mod ("Transcendent Alloy"), when it's one of theirs. */
  alloy?: string;
}

/** Every Verisium Alloy is named "... Alloy" ("Swift Alloy", "The Runebinder's Alloy"). */
const ALLOY_NAME = /\bAlloy$/;

export interface Poe2dbModData {
  modsBySlug: Map<string, Poe2dbMod[]>;
  /** Base types per page, as poe2db lists them — includes bases RePoE doesn't have yet. */
  baseNamesBySlug: Map<string, string[]>;
  /** Item classes whose every page was scraped — only these switch over from RePoE. */
  coveredItemClasses: Set<string>;
  missingPages: string[];
  matchedLines: number;
  unmatchedLines: Map<string, number>;
}

function generationTypeFor(pool: string, entry: Poe2dbModEntry): string {
  if (pool === "corrupted") return "corrupted";
  if (pool === "essence" || pool === "perfect_essence") return "essence";
  return entry.modGenerationTypeId === 1 ? "prefix" : entry.modGenerationTypeId === 2 ? "suffix" : "other";
}

function titleCase(pool: string): string {
  return pool.replace(/(^|_)(\w)/g, (_, sep: string, c: string) => (sep ? " " : "") + c.toUpperCase());
}

export async function loadPoe2dbMods(
  rawCacheDir: string,
  statIndex: TradeStatIndex,
  weaponClasses: Set<string>,
  armourClasses: Set<string>,
): Promise<Poe2dbModData> {
  const data: Poe2dbModData = {
    modsBySlug: new Map(),
    baseNamesBySlug: new Map(),
    coveredItemClasses: new Set(),
    missingPages: [],
    matchedLines: 0,
    unmatchedLines: new Map(),
  };

  for (const [itemClass, slugs] of Object.entries(POE2DB_MOD_PAGES)) {
    const isLocal = localityRuleFor(weaponClasses.has(itemClass), armourClasses.has(itemClass));
    let complete = true;
    for (const slug of slugs) {
      let file: Poe2dbPageFile;
      try {
        file = JSON.parse(await readFile(path.join(rawCacheDir, "poe2db", `${slug}.json`), "utf8")) as Poe2dbPageFile;
      } catch {
        complete = false;
        data.missingPages.push(slug);
        continue;
      }
      if (!file.pools.normal?.[0]?.lines) {
        // Cached by the scraper's older format (no per-line split).
        complete = false;
        data.missingPages.push(slug);
        continue;
      }
      data.baseNamesBySlug.set(slug, file.baseNames ?? []);

      const mods: Poe2dbMod[] = [];
      for (const pool of [...STANDARD_POOLS, ...CURRENCY_POOLS]) {
        const isCurrencyPool = CURRENCY_POOLS.includes(pool);
        for (const entry of file.pools[pool] ?? []) {
          const { resolved, unmatched } = resolvePoe2dbMod(statIndex, entry.lines, isLocal);
          data.matchedLines += resolved.length;
          for (const line of unmatched) data.unmatchedLines.set(line, (data.unmatchedLines.get(line) ?? 0) + 1);

          const alloy = ALLOY_NAME.test(entry.name) ? entry.name : undefined;
          // A currency pool's or an alloy's ladder is labelled with its own name.
          const source = isCurrencyPool ? (file.poolTitles?.[pool] ?? titleCase(pool)) : alloy;
          const generationType = generationTypeFor(pool, entry);
          const domain = pool === "desecrated" ? "desecrated" : "item";
          // Essence mods take a prefix/suffix slot too (poe2db marks which),
          // but mostly duplicate a normal mod; corrupted ones take none.
          const slot =
            entry.modGenerationTypeId === 1 ? "prefix" : entry.modGenerationTypeId === 2 ? "suffix" : undefined;
          const affixType = pool === "corrupted" ? undefined : slot;
          // Only a mod granting this one stat describes its tiers: a hybrid's
          // Life line ("Armour% + Life", one per defence type) is a different
          // ladder, and would otherwise swamp the plain Life tiers — the same
          // reason the RePoE path never builds tiers from multi-stat mods.
          const isSingleStat = resolved.length === 1 && unmatched.length === 0;
          const isPlainAffixPool = pool === "normal" || pool === "desecrated" || isCurrencyPool;
          const affixEvidence: AffixEvidence | undefined = affixType
            ? isSingleStat && isPlainAffixPool
              ? "primary"
              : "fallback"
            : undefined;
          for (const r of resolved) {
            // No affix name in the id: the same tier is listed on every page
            // of a class (Helmets_str, Helmets_int, ...), sometimes under a
            // different name, and must count once.
            const modId = `poe2db|${pool}|${entry.modFamily.join("+")}|${entry.level}|${r.text}`;
            mods.push({
              modId,
              statId: r.stat.id,
              affixType,
              affixEvidence,
              tierMod:
                isSingleStat && r.value
                  ? {
                      text: r.text,
                      domain,
                      generation_type: generationType,
                      required_level: entry.level,
                      // A hybrid mod's family list differs from the pure
                      // mod's, so the dominant-family pick in parse.ts's
                      // buildTiersForGroup keeps hybrids out of the plain ladder.
                      groups: [entry.modFamily.join("+")],
                      stats: [{ id: "poe2db", min: r.value[0], max: r.value[1] }],
                      spawn_weights: [],
                      ...(source ? { source } : {}),
                    }
                  : undefined,
              ...(alloy ? { alloy } : {}),
            });
          }
        }
      }
      data.modsBySlug.set(slug, mods);
    }
    if (complete) data.coveredItemClasses.add(itemClass);
  }

  return data;
}
