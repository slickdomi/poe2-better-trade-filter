import type { RepoeBaseItem, RepoeBaseItemsFile, RepoeMod, RepoeModsByBaseFile, RepoeModsFile } from "./types.js";

/**
 * mods_by_base.json nests entries under a cosmetic top-level category label
 * (e.g. "Sceptres"), but the tag-combo key underneath (e.g.
 * "sceptre,onehand,default") is what actually matches a base item's own
 * `tags` array (joined in the same order). Flattening drops the redundant
 * outer label and lets us look up eligible mods purely by tag-combo.
 */
export function flattenModsByBase(modsByBase: RepoeModsByBaseFile): Map<string, string[]> {
  const tagKeyToModIds = new Map<string, string[]>();
  for (const category of Object.values(modsByBase)) {
    for (const [tagKey, entry] of Object.entries(category)) {
      const modIds: string[] = [];
      for (const groupDict of Object.values(entry.mods ?? {})) {
        for (const modIdMap of Object.values(groupDict)) {
          modIds.push(...Object.keys(modIdMap));
        }
      }
      const existing = tagKeyToModIds.get(tagKey);
      if (existing) existing.push(...modIds);
      else tagKeyToModIds.set(tagKey, modIds);
    }
  }
  return tagKeyToModIds;
}

export function eligibleModIdsForItemClasses(
  itemClasses: string[],
  baseItems: RepoeBaseItemsFile,
  tagKeyToModIds: Map<string, string[]>,
): Set<string> {
  const result = new Set<string>();
  for (const base of Object.values(baseItems)) {
    if (!itemClasses.includes(base.item_class)) continue;
    for (const implicitId of base.implicits ?? []) result.add(implicitId);
    const tagKey = base.tags.join(",");
    const modIds = tagKeyToModIds.get(tagKey);
    if (modIds) for (const id of modIds) result.add(id);
  }
  return result;
}

/**
 * What RePoE still contributes for an item class whose ordinary rollable
 * mods come from poe2db instead (see parse.ts): each base's own implicits,
 * and the "unique" bucket (mods hardcoded onto Unique items, plus the
 * corruption-upgrade mods RePoE files under the same generation_type), which
 * feed uniqueEligibility. poe2db's per-type pages carry neither.
 */
export function implicitAndUniqueModIdsForItemClasses(
  itemClasses: string[],
  baseItems: RepoeBaseItemsFile,
  tagKeyToModIds: Map<string, string[]>,
  mods: RepoeModsFile,
): Set<string> {
  const result = new Set<string>();
  for (const base of Object.values(baseItems)) {
    if (!itemClasses.includes(base.item_class)) continue;
    for (const implicitId of base.implicits ?? []) result.add(implicitId);
    for (const id of tagKeyToModIds.get(base.tags.join(",")) ?? []) {
      if (mods[id]?.generation_type === "unique") result.add(id);
    }
  }
  return result;
}

/**
 * mods_by_base.json (the precomputed table above relies on) only covers
 * mods that spawn through the game's normal weighted-affix system — it has
 * zero entries for domain "desecrated" (Desecration/Boneshard boss mods),
 * confirmed against a live pull. Those mods still carry their own
 * `spawn_weights`, though, and PoE's own eligibility rule is simple: a mod
 * can appear on a base if any tag the base has appears in the mod's
 * `spawn_weights` with a positive weight (every base already lists
 * "default" among its own tags, so a mod whose only positive-weight entry
 * is "default" is picked up here too — no special-casing needed).
 *
 * This does NOT recover mods gated behind a purely virtual tag that no
 * base item ever actually carries (e.g. "genesis_tree_minion" — verified
 * against a live pull that zero base items have any `genesis_tree_*` tag).
 * See `poe2db/loadPoe2dbEligibility.ts` for how that's handled instead —
 * this file's own `spawn_weights`-tag approach to it was tried first and
 * found unreliable for that specific mod family (RePoE's tag value itself
 * doesn't match which item type the mod is actually obtainable on).
 */
export function residualEligibleModIds(
  itemClasses: string[],
  baseItems: RepoeBaseItemsFile,
  residualMods: [string, RepoeMod][],
): Set<string> {
  const result = new Set<string>();
  for (const base of Object.values(baseItems)) {
    if (!itemClasses.includes(base.item_class)) continue;
    const baseTagSet = new Set(base.tags);
    for (const [modId, mod] of residualMods) {
      if (mod.spawn_weights.some((sw) => sw.weight > 0 && baseTagSet.has(sw.tag))) {
        result.add(modId);
      }
    }
  }
  return result;
}

/** Same eligibility rule as `residualEligibleModIds`, for a single base item rather than a whole category's worth at once. */
export function residualEligibleModIdsForBase(base: RepoeBaseItem, residualMods: [string, RepoeMod][]): string[] {
  const baseTagSet = new Set(base.tags);
  return residualMods
    .filter(([, mod]) => mod.spawn_weights.some((sw) => sw.weight > 0 && baseTagSet.has(sw.tag)))
    .map(([id]) => id);
}

/**
 * Whether a mod can only ever spawn on a Time-Lost (radius) jewel: every tag
 * it spawns on with a positive weight is one of RePoE's radius jewel tags
 * (`radius_jewel`, `str_radius_jewel`, ...), which no other base carries.
 * See `resolveRadiusJewelStatId` for why these need their own matching.
 */
export function isRadiusJewelOnlyMod(mod: RepoeMod): boolean {
  const spawnTags = mod.spawn_weights.filter((sw) => sw.weight > 0).map((sw) => sw.tag);
  return spawnTags.length > 0 && spawnTags.every((tag) => tag.endsWith("radius_jewel"));
}

/** Mods reachable via `tagKeyToModIds` at all (any base, any tag combo) — used to find what's left over for `residualEligibleModIds` to pick up. */
export function collectCoveredModIds(tagKeyToModIds: Map<string, string[]>): Set<string> {
  const covered = new Set<string>();
  for (const modIds of tagKeyToModIds.values()) {
    for (const id of modIds) covered.add(id);
  }
  return covered;
}

export function buildResidualMods(mods: RepoeModsFile, covered: Set<string>): [string, RepoeMod][] {
  return Object.entries(mods).filter(
    ([id, m]) =>
      !covered.has(id) &&
      m.generation_type !== "unique" &&
      m.text &&
      m.stats.length === 1 &&
      m.spawn_weights.length > 0,
  );
}
