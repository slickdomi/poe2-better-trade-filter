export interface RepoeBaseItem {
  name: string;
  item_class: string;
  tags: string[];
  implicits: string[];
  requirements: { level: number; strength: number; dexterity: number; intelligence: number } | null;
  properties: Record<string, unknown> | null;
}

export type RepoeBaseItemsFile = Record<string, RepoeBaseItem>;

export interface RepoeMod {
  text: string;
  domain: string;
  generation_type: string;
  required_level: number;
  groups: string[];
  stats: { id: string; min: number; max: number }[];
  spawn_weights: { tag: string; weight: number }[];
}

export type RepoeModsFile = Record<string, RepoeMod>;

/** What parse.ts builds tier ladders from: a RePoE mod, or a poe2db stand-in shaped like one. */
export interface TierMod extends RepoeMod {
  /** Set only for a poe2db pool RePoE has no equivalent of: that pool's tier-group label, as poe2db titles it ("Thrud's Might"), or the Verisium Alloy granting the mod ("Swift Alloy"). */
  source?: string;
}

// entry.mods: generationType -> groupName -> modId -> requiredLevel
export interface RepoeModsByBaseEntry {
  bases: string[];
  mods: Record<string, Record<string, Record<string, number>>>;
  conditional_mods: unknown;
}

// category label -> tag-combo key (base.tags.join(",")) -> entry
export type RepoeModsByBaseFile = Record<string, Record<string, RepoeModsByBaseEntry>>;

export interface StatTier {
  tier: number;
  requiredLevel: number;
  min: number;
  max: number;
}

/** One rollable pool this stat can come from — "Base" (normal prefix/suffix crafting), "Corrupted", "Implicit", etc. — each with its own independent tier ladder. */
export interface StatTierGroup {
  source: string;
  tiers: StatTier[];
  /**
   * Present only when this source's tier ladder actually differs by item
   * type — e.g. a shared stat/text like "+# to Level of all Minion Skills"
   * is really two unrelated RePoE mod pools (a 3-tier armour ladder maxing
   * at +3, a 5-tier weapon ladder maxing at +5) that just happen to render
   * with the same trade stat id. When set, this group applies only to the
   * listed category ids; when absent, it applies to every category the
   * stat is eligible for (the common case — most stats' pools aren't
   * item-type-restricted at all).
   */
  categoryIds?: string[];
}

export interface TradeStatEntry {
  id: string;
  text: string;
  type: string;
  group: string;
  tierGroups?: StatTierGroup[];
  /** Which affix slot the stat occupies, when that's the same on every item type it rolls on as a prefix/suffix (some stats are implicit/corrupted/fractured-only). */
  affixType?: "prefix" | "suffix";
  /**
   * Present instead of `affixType` when the slot depends on the item type:
   * "+# to Level of all Minion Skills" is a prefix on a sceptre but a suffix
   * on a helmet. Category id -> slot, for each category where it's settled;
   * a category it's eligible on but missing from here is unknown there.
   */
  affixTypeByCategory?: Record<string, "prefix" | "suffix">;
  /**
   * Category id -> the Verisium Alloys ("Transcendent Alloy") that are the
   * only way this stat gets onto that item type: "+# to all Attributes" rolls
   * on rings, but on a dagger only an alloy adds it. Categories where it also
   * rolls any other way are left out.
   */
  alloyOnlyByCategory?: Record<string, string[]>;
}

export interface TradeStatGroup {
  id: string;
  label: string;
  entries: { id: string; text: string; type: string }[];
}

/** A trade-filters.json filter, passed through almost verbatim. */
export type FilterDef =
  | { id: string; text: string; minMax: true }
  | { id: string; text: string; options: { id: string; text: string }[] };

export interface RawFilterDef {
  id: string;
  text: string;
  minMax?: true;
  option?: { options: { id: string | null; text: string }[] };
}

export interface RawFilterGroup {
  id: string;
  filters: RawFilterDef[];
}

export interface FiltersOutput {
  generatedAt: string;
  leagues: { id: string; text: string }[];
  categories: { id: string; text: string }[];
  stats: TradeStatEntry[];
  eligibility: Record<string, string[]>;
  /** Mods that only appear on Unique items for this category (hardcoded, not part of the normal weighted-roll pool) — hidden unless the "show unique modifiers" toggle is on. Never overlaps `eligibility` for the same category. */
  uniqueEligibility: Record<string, string[]>;
  /** Same idea as `eligibility`, scoped to one exact base item name rather than a whole category — see parse.ts for why. */
  eligibilityByItemName: Record<string, string[]>;
  itemNamesByCategory: Record<string, string[]>;
  itemFilters: FilterDef[];
  reqFilters: FilterDef[];
  reqFilterIdsByCategory: Record<string, string[]>;
  miscFilters: FilterDef[];
  miscFilterIdsByCategory: Record<string, string[]>;
  equipmentFilters: FilterDef[];
  equipmentFilterIdsByCategory: Record<string, string[]>;
  /** Trade's "Endgame Filters" (waystone tier and properties), minus MAP_FILTER_IDS_NEVER_APPLICABLE. */
  mapFilters: FilterDef[];
  mapFilterIdsByCategory: Record<string, string[]>;
}

/** One mod as scraped from a poe2db "Modifiers Calc" page (see poe2dbScrape.ts). */
export interface Poe2dbModEntry {
  /** Affix name ("of the Brute"), or the essence/mod name for pools that have no affix name. */
  name: string;
  /** Item level the mod needs to roll. */
  level: number;
  /** 1 prefix, 2 suffix, 3 unique, 5 corrupted — the game's own ModGenerationType ids. */
  modGenerationTypeId: number;
  modFamily: string[];
  /** `lines` joined with spaces. */
  text: string;
  /** Display text, one entry per line the game renders (poe2db separates them with <br>). Ranges read "(5—8)", with an em dash. */
  lines: string[];
  /** Spawn weight (poe2db's "DropChance"). */
  weight: number;
  spawnTags: string[];
}

export interface Poe2dbPageFile {
  itemClass: string;
  slug: string;
  fetchedAt: string;
  /** Pool name as poe2db keys it ("normal", "corrupted", "desecrated", "essence", ...) -> its mods. */
  pools: Record<string, Poe2dbModEntry[]>;
  /** Pool name -> the title poe2db shows for it ("normal" -> "Base", "destruction" -> "Thrud's Might"). */
  poolTitles?: Record<string, string>;
  /** Base types the page lists for its item class, including ones RePoE doesn't have yet. */
  baseNames?: string[];
}
