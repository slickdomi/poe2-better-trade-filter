import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildLocalVariantIndex,
  buildTradeStatIndex,
  isLocalRepoeStatId,
  normalizeRepoeText,
  normalizeTradeText,
  resolveRadiusJewelStatId,
  resolveTradeStatId,
} from "./matchStatIds.js";
import {
  buildResidualMods,
  collectCoveredModIds,
  eligibleModIdsForItemClasses,
  flattenModsByBase,
  implicitAndUniqueModIdsForItemClasses,
  isRadiusJewelOnlyMod,
  residualEligibleModIds,
  residualEligibleModIdsForBase,
} from "./buildEligibility.js";
import { buildPassthroughFilters } from "./equipmentFilters.js";
import { buildItemNamesByCategory } from "./itemNames.js";
import { CATEGORY_ITEM_CLASSES } from "./categoryItemClasses.js";
import { loadPoe2dbGenesisTreeStatIds } from "./poe2db/loadPoe2dbEligibility.js";
import { loadPoe2dbMods } from "./poe2db/loadPoe2dbMods.js";
import { POE2DB_MOD_PAGES, poe2dbPageForBase } from "./poe2db/modPages.js";
import { loadPoe2dbUniqueStatIds } from "./poe2db/loadPoe2dbUniqueEligibility.js";
import {
  equipmentFilterIdsForCategory,
  MAP_FILTER_IDS_NEVER_APPLICABLE,
  mapFilterIdsForCategory,
  MISC_FILTER_IDS_NEVER_APPLICABLE,
  miscFilterIdsForCategory,
  reqFilterIdsForCategory,
} from "./categoryFilterScoping.js";
import type {
  FiltersOutput,
  RawFilterGroup,
  RepoeBaseItemsFile,
  RepoeModsByBaseFile,
  RepoeModsFile,
  StatTierGroup,
  TierMod,
  TradeStatEntry,
  TradeStatGroup,
} from "./types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAW_CACHE_DIR = path.resolve(HERE, "../raw-cache");
const OUTPUT_PATH = path.resolve(HERE, "../../web/src/data/filters.json");

async function loadJson<T>(name: string): Promise<T> {
  const raw = await readFile(path.join(RAW_CACHE_DIR, `${name}.json`), "utf8");
  return JSON.parse(raw) as T;
}

/**
 * The same trade stat can be reachable from more than one independent mod
 * pool — a normal prefix/suffix roll, a corrupted-implicit addition, a base
 * implicit — each with its own tier ladder (compare the official site's
 * "Base Prefix/Suffix" vs "Corrupted" vs "Implicit" sections on a stat's
 * tooltip). Group by source first, then within each source apply the same
 * "most common RePoE mod `group`" dedupe as before, since a single source
 * can still contain unrelated pools that happen to share a generation_type.
 */
const SOURCE_ORDER = ["Base", "Implicit", "Corrupted", "Desecrated", "Essence", "Unique", "Other"];

/** Currency pools, which poe2db titles itself ("Thrud's Might", ...), sit between Desecrated and Essence. */
function sourceRank(source: string): number {
  const index = SOURCE_ORDER.indexOf(source);
  return index === -1 ? SOURCE_ORDER.indexOf("Desecrated") + 0.5 : index;
}

function sourceForMod(mod: TierMod): string {
  if (mod.source) return mod.source;
  // domain "desecrated" mods (Abyssal Lich boss mods) are still ordinary
  // generation_type prefix/suffix rolls, but trade tracks them under their
  // own separate desecrated.stat_XXX id space (like fractured.stat_XXX) —
  // checked directly against a live pull rather than assumed. Route them
  // out before the generation_type switch so they never get merged into
  // the plain "Base" ladder.
  if (mod.domain === "desecrated") return "Desecrated";
  if (mod.generation_type === "essence") return "Essence";
  switch (mod.generation_type) {
    case "prefix":
    case "suffix":
      return "Base";
    case "corrupted":
      return "Corrupted";
    case "implicit":
      return "Implicit";
    case "unique":
      return "Unique";
    default:
      return "Other";
  }
}

function buildTiersForGroup(mods: TierMod[]) {
  const counts = new Map<string, number>();
  for (const m of mods) counts.set(m.groups[0] ?? "", (counts.get(m.groups[0] ?? "") ?? 0) + 1);
  const [dominantGroup] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const filtered = mods.filter((m) => (m.groups[0] ?? "") === dominantGroup);

  // The same tier can arrive twice: from RePoE and from poe2db where an
  // aggregate category ("armour") mixes classes from both, or as two RePoE
  // mods with identical rolls. A ladder lists it once.
  const seenTiers = new Set<string>();
  const sorted = [...filtered]
    .sort((a, b) => a.required_level - b.required_level)
    .filter((m) => {
      const key = `${m.required_level}:${m.stats[0].min}:${m.stats[0].max}`;
      return seenTiers.has(key) ? false : (seenTiers.add(key), true);
    });
  return sorted.map((m, i) => ({
    tier: sorted.length - i,
    requiredLevel: m.required_level,
    min: m.stats[0].min,
    max: m.stats[0].max,
  }));
}

type AffixKind = "prefix" | "suffix";

/** Per category, the slots a stat's mods take: `primary` from plain single-stat affixes, `fallback` from hybrids' lines and essence-only mods. */
interface AffixEvidenceSets {
  primary: Set<AffixKind>;
  fallback: Set<AffixKind>;
}

/**
 * A stat's prefix/suffix slot, which the app shows as a badge and counts
 * against the 3-prefix/3-suffix cap. The game puts the same stat in
 * different slots on different item types — "+# to Level of all Minion
 * Skills" is a prefix on a sceptre but a suffix on a helmet — so it's
 * settled per category: plain single-stat mods decide, and hybrids' lines
 * (a prefix hybrid with a Movement Speed line) or essence-only mods count
 * only where there's none. One slot everywhere is written as `affixType`;
 * otherwise `affixTypeByCategory` lists each category where it's settled,
 * and the app leaves the stat unknown (out of either count, where a wrong
 * one would block a valid pick) wherever it isn't.
 */
function resolveAffixTypes(
  byCategory: Map<string, AffixEvidenceSets> | undefined,
): Pick<TradeStatEntry, "affixType" | "affixTypeByCategory"> {
  if (!byCategory) return {};
  const settled: Record<string, AffixKind> = {};
  let anyConflict = false;
  for (const [categoryId, { primary, fallback }] of byCategory) {
    const kinds = primary.size > 0 ? primary : fallback;
    if (kinds.size === 1) settled[categoryId] = [...kinds][0];
    else anyConflict = true;
  }
  const values = new Set(Object.values(settled));
  if (values.size === 0) return {};
  if (values.size === 1 && !anyConflict) return { affixType: [...values][0] };
  return { affixTypeByCategory: Object.fromEntries(Object.entries(settled).sort(([a], [b]) => a.localeCompare(b))) };
}

/**
 * Some trade stats are a single displayed id/text shared by more than one
 * unrelated RePoE mod pool — e.g. "+# to Level of all Minion Skills" is a
 * 3-tier armour-only ladder (max +3) AND a completely separate 5-tier
 * weapon-only ladder (max +5), which happen to share the same mod `groups[0]`
 * (so `buildTiersForGroup`'s own dedupe can't tell them apart) and the same
 * trade stat id (so naively merging every matching mod produces a
 * Frankenstein ladder no single item can actually roll — e.g. showing a
 * Helmet a req-level-78 weapon-only tier). `modIdsByCategory` (every
 * category's own eligible mod ids for this stat) lets us split a source's
 * mods into the distinct subsets different categories actually resolve to,
 * so each subset gets its own tier ladder scoped to just those categories.
 */
function buildTierGroups(
  modsForStat: Map<string, TierMod>,
  modIdsByCategory: Map<string, Set<string>>,
): StatTierGroup[] {
  const modIdsBySource = new Map<string, string[]>();
  for (const [modId, mod] of modsForStat) {
    const source = sourceForMod(mod);
    const list = modIdsBySource.get(source);
    if (list) list.push(modId);
    else modIdsBySource.set(source, [modId]);
  }

  const tierGroups: StatTierGroup[] = [];

  function addGroup(source: string, modIds: string[], categoryIds?: string[]) {
    const tiers = buildTiersForGroup(modIds.map((id) => modsForStat.get(id)!));
    tierGroups.push({ source, tiers, ...(categoryIds ? { categoryIds } : {}) });
  }

  for (const [source, modIdsForSource] of modIdsBySource) {
    const sourceModIdSet = new Set(modIdsForSource);
    // Distinct subsets of this source's mods that different categories
    // resolve to — same subset key across categories means one shared
    // ladder; different keys mean genuinely different pools worth splitting.
    const subsetKeyToModIds = new Map<string, string[]>();
    const subsetKeyToCategories = new Map<string, string[]>();
    for (const [categoryId, catModIds] of modIdsByCategory) {
      const relevant = modIdsForSource.filter((id) => catModIds.has(id));
      if (relevant.length === 0) continue;
      const key = [...relevant].sort().join(",");
      if (!subsetKeyToModIds.has(key)) subsetKeyToModIds.set(key, relevant);
      const list = subsetKeyToCategories.get(key);
      if (list) list.push(categoryId);
      else subsetKeyToCategories.set(key, [categoryId]);
    }

    if (subsetKeyToModIds.size <= 1) {
      // No category-level split needed — either every category resolving
      // to this source shares the same mods, or this source isn't
      // category-tracked at all (untouched by the loop above, e.g. because
      // it only reached statCategoryModIds via a path that doesn't track
      // per-category — falls back to the full, un-split source pool).
      addGroup(source, [...sourceModIdSet]);
    } else {
      for (const [key, modIds] of subsetKeyToModIds) {
        addGroup(source, modIds, subsetKeyToCategories.get(key)!.sort());
      }
    }
  }
  tierGroups.sort((a, b) => sourceRank(a.source) - sourceRank(b.source));

  return tierGroups;
}

/**
 * RePoE gives some mods an extra stat fixed at [0..0] next to their real one
 * — e.g. every Precursor Tablet league mod carries a hidden
 * "breach_additional_core_league_level" / "ritual_additional_core_league_level"
 * / ... marker that has no text of its own. Left in, the mod counts as
 * multi-stat and gets skipped; when RePoE first added these markers, that
 * silently dropped ~70 tablet mods (map.tablet fell from 67 eligible stats to
 * 21). Stripped here, once, so every consumer of `mod.stats` sees the real stat.
 * A mod is left alone if nothing but zero-valued stats would remain.
 */
function dropZeroValuedMarkerStats(mods: RepoeModsFile): RepoeModsFile {
  for (const mod of Object.values(mods)) {
    if (mod.stats.length < 2) continue;
    const real = mod.stats.filter((s) => s.min !== 0 || s.max !== 0);
    if (real.length > 0) mod.stats = real;
  }
  return mods;
}

async function main() {
  const [tradeStats, tradeFilters, tradeLeagues, tradeItems, baseItems, rawMods, modsByBase] = await Promise.all([
    loadJson<{ result: TradeStatGroup[] }>("trade-stats"),
    loadJson<{ result: RawFilterGroup[] }>("trade-filters"),
    loadJson<{ result: { id: string; text: string }[] }>("trade-leagues"),
    loadJson<{ result: { id: string; label: string; entries: { type?: string }[] }[] }>("trade-items"),
    loadJson<RepoeBaseItemsFile>("repoe-base-items"),
    loadJson<RepoeModsFile>("repoe-mods"),
    loadJson<RepoeModsByBaseFile>("repoe-mods-by-base"),
  ]);
  const mods = dropZeroValuedMarkerStats(rawMods);

  const statIndex = buildTradeStatIndex(tradeStats.result);
  const localVariantByGlobalId = buildLocalVariantIndex(statIndex);
  const tagKeyToModIds = flattenModsByBase(modsByBase);
  const statTextById = new Map(tradeStats.result.flatMap((g) => g.entries).map((e) => [e.id, e.text]));

  // Mods mods_by_base.json has no entry for at all (e.g. domain "desecrated")
  // — matched instead via their own spawn_weights against each category's
  // bases. See residualEligibleModIds' doc comment for exactly what this
  // does and doesn't recover.
  const coveredModIds = collectCoveredModIds(tagKeyToModIds);
  const residualMods = buildResidualMods(mods, coveredModIds);
  console.log(`residual (non-mods_by_base) mods considered via spawn_weights: ${residualMods.length}`);

  // Genesis Tree / Otherworldly mods (rings/belts/etc. dropping pre-rolled
  // with normally-restricted mods): resolved from poe2db's scraped page
  // data, not RePoE's own spawn_weights tag — see loadPoe2dbEligibility.ts.
  const poe2dbGenesisStatIds = await loadPoe2dbGenesisTreeStatIds(RAW_CACHE_DIR, statIndex);
  console.log(`poe2db genesis-tree item classes with data: ${poe2dbGenesisStatIds.size}`);

  // Fills gaps in RePoE's own (incomplete) unique-item mod coverage — see
  // loadPoe2dbUniqueEligibility.ts's doc comment.
  const poe2dbUniqueStatIds = await loadPoe2dbUniqueStatIds(RAW_CACHE_DIR, statIndex, baseItems);
  console.log(`poe2db unique-item classes with data: ${poe2dbUniqueStatIds.size}`);

  // The ordinary rollable mods (prefix/suffix, corrupted, desecrated,
  // essence) of every item class in POE2DB_MOD_PAGES come from poe2db's
  // per-type pages, not RePoE. poe2db carries the current game text the day
  // a patch lands, where RePoE has lagged a release by weeks, and its
  // display text splits per stat, so mods granting several stats (flat
  // "Adds # to #" damage, hybrids) resolve instead of being skipped. RePoE
  // still supplies implicits, unique mods, and every class poe2db can't
  // cover (see modPages.ts).
  const weaponClasses = new Set(CATEGORY_ITEM_CLASSES.weapon);
  const armourClasses = new Set(CATEGORY_ITEM_CLASSES.armour.filter((c) => c !== "Quiver"));
  const poe2db = await loadPoe2dbMods(RAW_CACHE_DIR, statIndex, weaponClasses, armourClasses);
  const poe2dbUnmatchedTotal = [...poe2db.unmatchedLines.values()].reduce((a, b) => a + b, 0);
  console.log(
    `poe2db mod pages: ${poe2db.coveredItemClasses.size} item classes, ${poe2db.matchedLines} lines matched, ` +
      `${poe2dbUnmatchedTotal} unmatched (${poe2db.unmatchedLines.size} distinct, listed in raw-cache/poe2db-unmatched.txt)`,
  );
  for (const slug of poe2db.missingPages) {
    console.warn(`WARNING: no usable poe2db data for page "${slug}" — its item class falls back to RePoE, which may be stale`);
  }
  await writeFile(
    path.join(RAW_CACHE_DIR, "poe2db-unmatched.txt"),
    [...poe2db.unmatchedLines.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([line, count]) => `${count}\t${line}`)
      .join("\n"),
    "utf8",
  );
  /** Stat -> category -> the affix slots its mods take there; see resolveAffixTypes. */
  const affixEvidence = new Map<string, Map<string, AffixEvidenceSets>>();
  /** Stat -> category -> the Verisium Alloys that are its only source there (TradeStatEntry.alloyOnlyByCategory). */
  const alloyOnlyByStat = new Map<string, Record<string, string[]>>();

  /**
   * poe2db's scraped mod text carries no local/global marker (see
   * buildLocalVariantIndex), so a scraped "+# to maximum Energy Shield" on a
   * body armour resolves to trade's *global* id, even though trade indexes
   * that armour's own Energy Shield under the "(Local)" one. The category's
   * ordinary-roll pool does make the distinction (RePoE through its stat ids,
   * poe2db's pages through the per-class rule in resolvePoe2dbText.ts), so
   * where that pool landed on the local twin, that's taken as evidence the
   * category's items are indexed there and the scraped id is corrected to
   * match. With no such evidence (the twin never shows up in normal rolls for
   * this category) the scraped id is left exactly as resolved.
   */
  const preferLocalVariant = (statId: string, repoeStatIds: Set<string>): string => {
    const localId = localVariantByGlobalId.get(statId);
    return localId && repoeStatIds.has(localId) ? localId : statId;
  };

  const categoryOptionText = new Map<string, string>();
  const typeFilters = tradeFilters.result.find((g) => g.id === "type_filters");
  const categoryFilter = typeFilters?.filters.find((f) => f.id === "category");
  for (const option of categoryFilter?.option?.options ?? []) {
    if (option.id) categoryOptionText.set(option.id, option.text);
  }

  const usedStatIds = new Set<string>();
  // The mod pool behind a stat is mostly shared across every category that
  // resolves to it, so mods are deduped by modId globally here...
  const statIdToMods = new Map<string, Map<string, TierMod>>();
  // ...but a handful of stats are actually two+ unrelated item-type-specific
  // pools sharing one displayed id/text (see buildTierGroups' doc comment),
  // so this also tracks exactly which mod ids each individual category
  // resolves to, letting buildTierGroups split those cases back apart.
  const statCategoryModIds = new Map<string, Map<string, Set<string>>>();
  // Feeds eligibilityByItemName below — cheap to keep since resolution
  // already happens once per modId here regardless.
  const modIdToStatId = new Map<string, string>();
  const eligibility: Record<string, string[]> = {};
  const uniqueEligibility: Record<string, string[]> = {};
  const reqFilterIdsByCategory: Record<string, string[]> = {};
  const equipmentFilterIdsByCategory: Record<string, string[]> = {};
  const categories: { id: string; text: string }[] = [];
  let matched = 0;
  let unmatched = 0;
  let skippedMultiStat = 0;

  for (const [categoryId, repoeClasses] of Object.entries(CATEGORY_ITEM_CLASSES)) {
    const text = categoryOptionText.get(categoryId);
    if (!text) {
      console.warn(`category "${categoryId}" not found in trade data/filters, skipping`);
      continue;
    }
    categories.push({ id: categoryId, text });

    const poe2dbClasses = repoeClasses.filter((c) => poe2db.coveredItemClasses.has(c));
    const repoeOnlyClasses = repoeClasses.filter((c) => !poe2db.coveredItemClasses.has(c));
    const modIds = new Set([
      ...eligibleModIdsForItemClasses(repoeOnlyClasses, baseItems, tagKeyToModIds),
      ...residualEligibleModIds(repoeOnlyClasses, baseItems, residualMods),
      ...implicitAndUniqueModIdsForItemClasses(poe2dbClasses, baseItems, tagKeyToModIds, mods),
    ]);
    const statIds = new Set<string>();
    // mods_by_base.json's per-base-tag entries include a "unique" bucket:
    // mods hardcoded onto specific Unique items rather than part of the
    // normal weighted-roll pool. Tracked separately (not merged into
    // `statIds`/`eligibility`) so they only surface behind the "show unique
    // modifiers" toggle, not by default.
    const uniqueStatIds = new Set<string>();
    // A stat only a Verisium Alloy brings here is tagged with the alloy;
    // any other source for it in this category clears that.
    const alloysByStat = new Map<string, Set<string>>();
    const rollsWithoutAlloy = new Set<string>();

    // Feeds buildTierGroups: the mods behind each stat, overall and per category.
    const recordAffix = (statId: string, kind: AffixKind, strength: keyof AffixEvidenceSets) => {
      let byCategory = affixEvidence.get(statId);
      if (!byCategory) {
        byCategory = new Map();
        affixEvidence.set(statId, byCategory);
      }
      let sets = byCategory.get(categoryId);
      if (!sets) {
        sets = { primary: new Set(), fallback: new Set() };
        byCategory.set(categoryId, sets);
      }
      sets[strength].add(kind);
    };

    const recordTierMod = (modId: string, mod: TierMod, statId: string) => {
      let modsForStat = statIdToMods.get(statId);
      if (!modsForStat) {
        modsForStat = new Map();
        statIdToMods.set(statId, modsForStat);
      }
      modsForStat.set(modId, mod);

      let modIdsByCategory = statCategoryModIds.get(statId);
      if (!modIdsByCategory) {
        modIdsByCategory = new Map();
        statCategoryModIds.set(statId, modIdsByCategory);
      }
      let categoryModIdSet = modIdsByCategory.get(categoryId);
      if (!categoryModIdSet) {
        categoryModIdSet = new Set();
        modIdsByCategory.set(categoryId, categoryModIdSet);
      }
      categoryModIdSet.add(modId);
    };

    for (const modId of modIds) {
      const mod = mods[modId];
      if (!mod || !mod.text) continue;
      if (mod.stats.length !== 1) {
        skippedMultiStat++;
        continue;
      }
      const isUnique = mod.generation_type === "unique";
      const isImplicit = mod.generation_type === "implicit";
      const bucketOrder = isImplicit ? ["implicit", "explicit"] : ["explicit", "implicit"];
      const normalized = normalizeRepoeText(mod.text, mod.stats[0].min, mod.stats[0].max);
      // A Time-Lost jewel mod falls back to plain text matching only when its
      // own stat already is a radius effect ("local_jewel_*", e.g. "#%
      // increased Effect of Small Passive Skills in Radius"). Any other one
      // landing on the plain stat is the mismatch resolveRadiusJewelStatId
      // exists to avoid, so it stays unmatched instead.
      const isRadiusJewelMod = isRadiusJewelOnlyMod(mod);
      const resolved = isRadiusJewelMod
        ? (resolveRadiusJewelStatId(statIndex, normalized, mod.domain === "desecrated" ? "desecrated" : undefined) ??
          (mod.stats[0].id.startsWith("local_jewel_") ? resolveTradeStatId(statIndex, bucketOrder, normalized) : undefined))
        : resolveTradeStatId(statIndex, bucketOrder, normalized, isLocalRepoeStatId(mod.stats[0].id));
      if (isRadiusJewelMod && !resolved) console.warn(`radius jewel mod "${modId}" matched no trade stat: ${normalized}`);
      if (resolved) {
        (isUnique ? uniqueStatIds : statIds).add(resolved.id);
        if (!isUnique) rollsWithoutAlloy.add(resolved.id);
        usedStatIds.add(resolved.id);
        modIdToStatId.set(modId, resolved.id);
        matched++;
        // Collected per pool (Base/Corrupted/Implicit) in buildTierGroups
        // below, not merged — each gets its own independent ladder.
        recordTierMod(modId, mod, resolved.id);
        // Desecrated mods take an ordinary slot too, just from another source.
        if (mod.generation_type === "prefix" || mod.generation_type === "suffix") {
          recordAffix(resolved.id, mod.generation_type, "primary");
        }
      } else {
        unmatched++;
      }
    }

    // poe2db's per-type pages: the ordinary rollable mods of every class
    // they cover (see loadPoe2dbMods.ts).
    for (const itemClass of poe2dbClasses) {
      for (const slug of POE2DB_MOD_PAGES[itemClass]) {
        for (const m of poe2db.modsBySlug.get(slug) ?? []) {
          statIds.add(m.statId);
          if (m.alloy) {
            let alloys = alloysByStat.get(m.statId);
            if (!alloys) {
              alloys = new Set();
              alloysByStat.set(m.statId, alloys);
            }
            alloys.add(m.alloy);
          } else {
            rollsWithoutAlloy.add(m.statId);
          }
          usedStatIds.add(m.statId);
          modIdToStatId.set(m.modId, m.statId);
          if (m.tierMod) recordTierMod(m.modId, m.tierMod, m.statId);
          if (m.affixType && m.affixEvidence) recordAffix(m.statId, m.affixType, m.affixEvidence);
        }
      }
    }

    // Snapshot of what the per-mod sources (RePoE's mods, poe2db's pages)
    // resolved to, taken before the Genesis Tree / unique unions below add
    // to it — that's the pool `preferLocalVariant` treats as evidence, and it
    // must not shift depending on which union ran first.
    const repoeStatIds = new Set(statIds);

    // Genesis Tree / Otherworldly: union in poe2db's page-confirmed stat
    // ids for every item class this category maps to.
    for (const itemClass of repoeClasses) {
      const poe2dbIds = poe2dbGenesisStatIds.get(itemClass);
      if (!poe2dbIds) continue;
      for (const scrapedId of poe2dbIds) {
        const id = preferLocalVariant(scrapedId, repoeStatIds);
        statIds.add(id);
        rollsWithoutAlloy.add(id);
        usedStatIds.add(id);
      }
    }

    // Union in poe2db-scraped unique-item mods for every item class this
    // category maps to — recovers uniques RePoE's own data doesn't model.
    for (const itemClass of repoeClasses) {
      const poe2dbUniqueIds = poe2dbUniqueStatIds.get(itemClass);
      if (!poe2dbUniqueIds) continue;
      for (const scrapedId of poe2dbUniqueIds) {
        const id = preferLocalVariant(scrapedId, repoeStatIds);
        uniqueStatIds.add(id);
        usedStatIds.add(id);
      }
    }

    eligibility[categoryId] = [...statIds].sort();
    for (const [statId, alloys] of alloysByStat) {
      if (rollsWithoutAlloy.has(statId)) continue;
      let byCategory = alloyOnlyByStat.get(statId);
      if (!byCategory) {
        byCategory = {};
        alloyOnlyByStat.set(statId, byCategory);
      }
      byCategory[categoryId] = [...alloys].sort();
    }
    // Only expose a unique-only mod once it's not *also* reachable via a
    // normal roll for this category — if it is, it already shows up
    // without needing the toggle.
    uniqueEligibility[categoryId] = [...uniqueStatIds].filter((id) => !statIds.has(id)).sort();
    reqFilterIdsByCategory[categoryId] = reqFilterIdsForCategory(repoeClasses, baseItems);
    // Word-bounded so this doesn't false-positive on "Azmeri Spirit(s)" —
    // an unrelated map-boss monster type, matched once Tablets were added
    // (their mods reference it, e.g. "Map has #% increased chance to
    // contain Azmeri Spirits") — which is a wholly different thing from the
    // Spirit resource this filter is actually about.
    const hasSpiritStat = [...statIds].some((id) => /\bSpirit\b/.test(statTextById.get(id) ?? ""));
    equipmentFilterIdsByCategory[categoryId] = equipmentFilterIdsForCategory(
      repoeClasses,
      baseItems,
      categoryId,
      hasSpiritStat,
    );
  }

  // Per-exact-base-item eligibility, distinct from the broader per-category
  // union above — deliberately opt-in per category (`ITEM_NAME_ELIGIBILITY_CATEGORIES`
  // below), not derived automatically for every category. Most equipment
  // categories DO turn out to have base-name-level mod pool variance if you
  // go looking (e.g. "Runeforged"/"Runemastered" base variants carry an
  // extra RePoE tag, which does resolve to a genuinely different mod
  // pool) — but rolling that out everywhere would ~4x this file's size for
  // hundreds of base names most users will never need narrowed, and is a
  // much bigger, unvetted change than what was actually asked for. Tablets
  // and jewels are the cases this is worth it for. Each of the 8 tablet types
  // (Abyss, Breach, Ritual, ...) has its own disjoint mod pool despite
  // sharing one trade category ("Tablet") with no per-type sub-category to
  // filter on — the app uses this to narrow "other available modifiers"
  // down to just Breach-compatible ones once a Breach-only modifier (or the
  // "Breach Tablet" base type) is chosen, without needing a real trade-API
  // category for it. Jewels are the same story: a Time-Lost jewel only rolls
  // "... Passive Skills in Radius also grant ..." mods and a regular jewel
  // only their plain versions, yet both share the one "Jewel" category.
  const ITEM_NAME_ELIGIBILITY_CATEGORIES = ["map.tablet", "jewel"];
  const eligibilityByItemName: Record<string, string[]> = {};
  for (const [categoryId, repoeClasses] of Object.entries(CATEGORY_ITEM_CLASSES)) {
    if (!ITEM_NAME_ELIGIBILITY_CATEGORIES.includes(categoryId)) continue;
    const statIdsByName = new Map<string, Set<string>>();
    for (const base of Object.values(baseItems)) {
      if (!repoeClasses.includes(base.item_class)) continue;
      const statIds = statIdsByName.get(base.name) ?? new Set<string>();
      // A poe2db-covered class takes its rollable mods from the base's own
      // page where the class is split per base (jewels), else from all of
      // the class's pages; RePoE still adds the base's implicits.
      const poe2dbSlugs = !poe2db.coveredItemClasses.has(base.item_class)
        ? undefined
        : [poe2dbPageForBase(base.item_class, base.name) ?? POE2DB_MOD_PAGES[base.item_class]].flat();
      const modIds = new Set(
        poe2dbSlugs
          ? [...base.implicits, ...poe2dbSlugs.flatMap((slug) => (poe2db.modsBySlug.get(slug) ?? []).map((m) => m.modId))]
          : [
              ...base.implicits,
              ...(tagKeyToModIds.get(base.tags.join(",")) ?? []),
              ...residualEligibleModIdsForBase(base, residualMods),
            ],
      );
      for (const modId of modIds) {
        if (mods[modId]?.generation_type === "unique") continue; // hidden by default, like eligibility above
        const statId = modIdToStatId.get(modId);
        if (statId) statIds.add(statId);
      }
      statIdsByName.set(base.name, statIds);
    }

    const sortedByName = [...statIdsByName.entries()].map(([name, ids]) => [name, [...ids].sort()] as const);
    const firstKey = JSON.stringify(sortedByName[0]?.[1] ?? []);
    const isHomogeneous = sortedByName.every(([, ids]) => JSON.stringify(ids) === firstKey);
    if (sortedByName.length > 1 && !isHomogeneous) {
      for (const [name, ids] of sortedByName) eligibilityByItemName[name] = ids;
    }
  }

  console.log(
    `stat matching: ${matched} matched, ${unmatched} unmatched, ${skippedMultiStat} multi-stat mods skipped`,
  );

  const stats: TradeStatEntry[] = tradeStats.result.flatMap((g) =>
    g.entries
      .filter((e) => usedStatIds.has(e.id))
      .map((e) => {
        const modsForStat = statIdToMods.get(e.id);
        const tierGroups = modsForStat ? buildTierGroups(modsForStat, statCategoryModIds.get(e.id) ?? new Map()) : [];
        return {
          id: e.id,
          text: e.text,
          type: e.type,
          group: g.label,
          tierGroups: tierGroups.length > 0 ? tierGroups : undefined,
          ...resolveAffixTypes(affixEvidence.get(e.id)),
          ...(alloyOnlyByStat.has(e.id) ? { alloyOnlyByCategory: alloyOnlyByStat.get(e.id) } : {}),
        };
      }),
  );

  // Desecrated mods already have their own tierGroup (via sourceForMod
  // above), built from their own mod entries — so unlike Fractured, this
  // doesn't reuse another group's tiers, it just relocates the group that's
  // already there onto its own separate desecrated.stat_XXX entry (trade
  // tracks these with a distinct id, same as fractured).
  const desecratedBucket = statIndex.get("desecrated");
  const desecratedAdditionsByCategory: Record<string, string[]> = {};
  const baseIdToDesecratedId = new Map<string, string>();
  for (const stat of [...stats]) {
    if (!stat.tierGroups) continue;
    // Almost always exactly one, but split like "Base" can be (see
    // buildTierGroups), so pull every "Desecrated" group, not just the first.
    const desecratedGroups = stat.tierGroups.filter((g) => g.source === "Desecrated");
    if (desecratedGroups.length === 0) continue;
    stat.tierGroups = stat.tierGroups.filter((g) => g.source !== "Desecrated");
    if (stat.tierGroups.length === 0) stat.tierGroups = undefined;

    const desecratedEntry = desecratedBucket?.get(normalizeTradeText(stat.text));
    if (!desecratedEntry) continue;

    stats.push({
      id: desecratedEntry.id,
      text: desecratedEntry.text,
      type: desecratedEntry.type,
      group: "Desecrated",
      tierGroups: desecratedGroups,
      affixType: stat.affixType,
      affixTypeByCategory: stat.affixTypeByCategory,
    });
    baseIdToDesecratedId.set(stat.id, desecratedEntry.id);
    for (const [categoryId, ids] of Object.entries(eligibility)) {
      // Where only an alloy brings the stat, no desecrated mod does either.
      if (ids.includes(stat.id) && !stat.alloyOnlyByCategory?.[categoryId]) {
        (desecratedAdditionsByCategory[categoryId] ??= []).push(desecratedEntry.id);
      }
    }
  }
  for (const [categoryId, ids] of Object.entries(desecratedAdditionsByCategory)) {
    eligibility[categoryId] = [...eligibility[categoryId], ...ids].sort();
  }

  // Fracturing doesn't change a mod's roll — it just locks whichever value
  // an already-rolled Base affix has — so any stat with a "Base" pool that
  // also has a same-worded entry in trade's separate `fractured` stat group
  // gets exposed as its own selectable "Fractured" variant, reusing the
  // Base tier ladder and eligible everywhere the Base version is.
  const fracturedBucket = statIndex.get("fractured");
  const fracturedAdditionsByCategory: Record<string, string[]> = {};
  const baseIdToFracturedId = new Map<string, string>();
  for (const stat of [...stats]) {
    // A stat's "Base" pool can itself be split into item-type-scoped
    // variants (see buildTierGroups) — carry every variant over, each still
    // scoped to the same categoryIds, so Fractured doesn't collapse them.
    const baseGroups = stat.tierGroups?.filter((g) => g.source === "Base") ?? [];
    if (baseGroups.length === 0) continue;
    const fracturedEntry = fracturedBucket?.get(normalizeTradeText(stat.text));
    if (!fracturedEntry) continue;

    stats.push({
      id: fracturedEntry.id,
      text: fracturedEntry.text,
      type: fracturedEntry.type,
      group: "Fractured",
      tierGroups: baseGroups.map((g) => ({
        source: "Fractured",
        tiers: g.tiers,
        ...(g.categoryIds ? { categoryIds: g.categoryIds } : {}),
      })),
      affixType: stat.affixType,
      affixTypeByCategory: stat.affixTypeByCategory,
      // Fracturing locks a mod already on the item, alloy-granted ones included.
      alloyOnlyByCategory: stat.alloyOnlyByCategory,
    });
    baseIdToFracturedId.set(stat.id, fracturedEntry.id);
    for (const [categoryId, ids] of Object.entries(eligibility)) {
      if (ids.includes(stat.id)) {
        (fracturedAdditionsByCategory[categoryId] ??= []).push(fracturedEntry.id);
      }
    }
  }
  for (const [categoryId, ids] of Object.entries(fracturedAdditionsByCategory)) {
    eligibility[categoryId] = [...eligibility[categoryId], ...ids].sort();
  }

  // Mirror the same Desecrated/Fractured variant additions into the
  // per-item-name eligibility built earlier, which predates both (it's
  // derived straight from modIdToStatId, not from `stats`/`eligibility`) —
  // otherwise narrowing by item name would wrongly hide a still-valid
  // Desecrated/Fractured version of a stat a base can actually roll.
  for (const [name, ids] of Object.entries(eligibilityByItemName)) {
    const extra: string[] = [];
    for (const id of ids) {
      const desecrated = baseIdToDesecratedId.get(id);
      if (desecrated) extra.push(desecrated);
      const fractured = baseIdToFracturedId.get(id);
      if (fractured) extra.push(fractured);
    }
    if (extra.length > 0) eligibilityByItemName[name] = [...ids, ...extra].sort();
  }

  const validItemNames = new Set(tradeItems.result.flatMap((g) => g.entries.flatMap((e) => (e.type ? [e.type] : []))));
  const poe2dbBaseNames = new Map(
    [...poe2db.coveredItemClasses].map((itemClass) => [
      itemClass,
      POE2DB_MOD_PAGES[itemClass].flatMap((slug) => poe2db.baseNamesBySlug.get(slug) ?? []),
    ]),
  );
  const itemNamesByCategory = buildItemNamesByCategory(
    CATEGORY_ITEM_CLASSES,
    baseItems,
    validItemNames,
    poe2dbBaseNames,
  );
  const itemFilters = buildPassthroughFilters(tradeFilters.result, "type_filters", ["rarity", "ilvl", "quality"]);
  const reqFilters = buildPassthroughFilters(tradeFilters.result, "req_filters");
  const miscFilters = buildPassthroughFilters(tradeFilters.result, "misc_filters").filter(
    (f) => !MISC_FILTER_IDS_NEVER_APPLICABLE.includes(f.id),
  );
  const equipmentFilters = buildPassthroughFilters(tradeFilters.result, "equipment_filters");
  const mapFilters = buildPassthroughFilters(tradeFilters.result, "map_filters").filter(
    (f) => !MAP_FILTER_IDS_NEVER_APPLICABLE.includes(f.id),
  );

  const miscFilterIds = miscFilters.map((f) => f.id);
  const mapFilterIds = mapFilters.map((f) => f.id);
  const miscFilterIdsByCategory: Record<string, string[]> = {};
  const mapFilterIdsByCategory: Record<string, string[]> = {};
  for (const categoryId of Object.keys(CATEGORY_ITEM_CLASSES)) {
    miscFilterIdsByCategory[categoryId] = miscFilterIdsForCategory(miscFilterIds, categoryId);
    mapFilterIdsByCategory[categoryId] = mapFilterIdsForCategory(mapFilterIds, categoryId);
  }

  const output: FiltersOutput = {
    generatedAt: new Date().toISOString(),
    leagues: tradeLeagues.result.map((l) => ({ id: l.id, text: l.text })),
    categories,
    stats,
    eligibility,
    uniqueEligibility,
    eligibilityByItemName,
    itemNamesByCategory,
    itemFilters,
    reqFilters,
    reqFilterIdsByCategory,
    miscFilters,
    miscFilterIdsByCategory,
    equipmentFilters,
    equipmentFilterIdsByCategory,
    mapFilters,
    mapFilterIdsByCategory,
  };

  await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, JSON.stringify(output), "utf8");
  console.log(`wrote ${OUTPUT_PATH} (${categories.length} categories, ${stats.length} stats)`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
