export interface StatTier {
  tier: number;
  requiredLevel: number;
  min: number;
  max: number;
}

export interface StatTierGroup {
  source: string;
  tiers: StatTier[];
  /**
   * Present only when this source's tier ladder actually differs by item
   * type (e.g. a stat shared by an armour-only mod pool and an unrelated
   * weapon-only mod pool that happen to render with the same trade stat
   * id). When set, restrict display to a chosen category among these ids;
   * when absent, the group applies regardless of category.
   */
  categoryIds?: string[];
}

export interface TradeStatEntry {
  id: string;
  text: string;
  type: string;
  group: string;
  tierGroups?: StatTierGroup[];
  /** The affix slot the stat takes, when it's the same on every item type. */
  affixType?: "prefix" | "suffix";
  /**
   * Instead of `affixType`, when the slot depends on the item type ("+# to
   * Level of all Minion Skills": prefix on a sceptre, suffix on a helmet).
   * Category id -> slot; a category the stat is eligible on but that's missing
   * here leaves it unknown there.
   */
  affixTypeByCategory?: Record<string, "prefix" | "suffix">;
  /**
   * Category id -> the Verisium Alloys that are the only way this stat gets
   * onto that item type ("+# to all Attributes" on a dagger: Transcendent
   * Alloy). Categories where it also rolls any other way aren't listed.
   */
  alloyOnlyByCategory?: Record<string, string[]>;
}

export type FilterDef =
  | { id: string; text: string; minMax: true }
  | { id: string; text: string; options: { id: string; text: string }[] };

export interface FiltersData {
  generatedAt: string;
  leagues: { id: string; text: string }[];
  categories: { id: string; text: string }[];
  stats: TradeStatEntry[];
  eligibility: Record<string, string[]>;
  /**
   * Mods that only appear on Unique items for this category — hardcoded
   * onto specific Uniques rather than part of the normal weighted-roll
   * pool, so they're hidden from `availableStats` unless the "show unique
   * modifiers" toggle is on. Never overlaps `eligibility` for the same
   * category (a stat reachable either way is already in `eligibility`).
   */
  uniqueEligibility: Record<string, string[]>;
  /**
   * Same idea as `eligibility`, scoped to one exact base item name rather
   * than a whole category. Usually identical to (a superset containing) the
   * category's own pool, since most item types share one mod pool across
   * every base name — Tablets are the exception this exists for: each of
   * the 8 tablet types has its own disjoint pool despite sharing one trade
   * category with no per-type sub-category to filter on. Jewels too: a
   * Time-Lost jewel rolls only "... Passive Skills in Radius also grant ..."
   * mods, a regular jewel only their plain versions.
   */
  eligibilityByItemName: Record<string, string[]>;
  itemNamesByCategory: Record<string, string[]>;
  itemFilters: FilterDef[];
  reqFilters: FilterDef[];
  reqFilterIdsByCategory: Record<string, string[]>;
  miscFilters: FilterDef[];
  miscFilterIdsByCategory: Record<string, string[]>;
  equipmentFilters: FilterDef[];
  equipmentFilterIdsByCategory: Record<string, string[]>;
  /** The trade site's "Endgame Filters": waystone tier and properties (Revives Available, Pack Size, ...). */
  mapFilters: FilterDef[];
  mapFilterIdsByCategory: Record<string, string[]>;
}

export type MiscFilterGroup = "itemFilters" | "equipmentFilters" | "reqFilters" | "miscFilters" | "mapFilters";
export type MiscFilterValue = { option: string } | { min?: number; max?: number };

/**
 * Mirrors the trade API's stat-group boolean modes (these are literally the
 * wire values the API's own "type" field takes, confirmed against the trade
 * site's own stat-filter documentation and public trade-tool source):
 *  - "and": every filter must match — the always-present default section.
 *  - "not": none of the filters may match.
 *  - "count": at least/most N of the filters must match (the section's
 *    min/max), rather than requiring every one of them.
 *  - "if": each filter is optional, but if the item does have it, its value
 *    must still fall within that filter's own min/max.
 *  - "weight": a per-filter weighted sum must fall within the section's
 *    min/max — and each filter is *also* individually capped as though its
 *    own value alone made up the whole sum (the original, stricter version).
 *  - "weight2": same weighted-sum idea, without that individual cap — an
 *    item can pass on a strong single stat even if a lesser-weighted one
 *    would have failed alone.
 */
export type StatSectionType = "and" | "count" | "weight" | "weight2" | "not" | "if";

export type Step =
  | { kind: "category"; categoryId: string }
  | {
      kind: "stat";
      statId: string;
      sectionId?: string;
      min?: number;
      max?: number;
      weight?: number;
      /** Unticked: kept in the list but left out of the search. Absent (every step saved before this existed) means enabled. */
      disabled?: boolean;
    }
  | { kind: "statSection"; sectionId: string; type: StatSectionType; min?: number; max?: number }
  | { kind: "itemName"; name: string }
  | { kind: "misc"; group: MiscFilterGroup; filterId: string; value: MiscFilterValue };

/**
 * The trade site's seller-availability filter. Values are the literal
 * `status.option` strings the trade API expects — confirmed by decoding
 * real trade-site share links for each choice.
 */
export type StatusOption = "securable" | "available" | "online" | "onlineleague" | "any";

export const STATUS_OPTIONS: { id: StatusOption; label: string }[] = [
  { id: "securable", label: "Instant buyout" },
  { id: "available", label: "Instant buyout and in person" },
  { id: "online", label: "Online (in person)" },
  { id: "onlineleague", label: "Online in league (in person)" },
  { id: "any", label: "Any" },
];

/**
 * Currency ids for the trade site's Buyout Price filter (`trade_filters.price`),
 * taken from the official trade-filters.json. "" (real API id: null) is the
 * default "Exalted Orb Equivalent" normalization, not "no currency".
 */
export const PRICE_CURRENCY_OPTIONS: { id: string; text: string }[] = [
  { id: "", text: "Exalted Orb Equivalent" },
  { id: "exalted_divine", text: "Exalted or Divine Orbs" },
  { id: "aug", text: "Orb of Augmentation" },
  { id: "transmute", text: "Orb of Transmutation" },
  { id: "exalted", text: "Exalted Orb" },
  { id: "regal", text: "Regal Orb" },
  { id: "chaos", text: "Chaos Orb" },
  { id: "vaal", text: "Vaal Orb" },
  { id: "alch", text: "Orb of Alchemy" },
  { id: "divine", text: "Divine Orb" },
  { id: "annul", text: "Orb of Annulment" },
  { id: "mirror", text: "Mirror of Kalandra" },
];

export interface BuyoutPriceValue {
  currency: string;
  min?: number;
  max?: number;
}

/**
 * Everything needed to reproduce a search exactly — the same bundle used by
 * both a saved query (see `SavedQuery`, which extends this with an id/name)
 * and a shareable link (see `lib/shareUrl.ts`).
 */
export interface QuerySnapshot {
  league: string;
  status: StatusOption;
  buyoutPrice: BuyoutPriceValue;
  enforceAffixCap: boolean;
  includeUniqueMods: boolean;
  steps: Step[];
}

/**
 * The Regex generator tab's counterpart to `QuerySnapshot` — just the
 * pipeline, since an in-game search has no league, seller, or price. Saved
 * regexes store this (see `SavedRegex` in lib/savedQueries.ts).
 */
export interface RegexSnapshot {
  enforceAffixCap: boolean;
  includeUniqueMods: boolean;
  steps: Step[];
}

/** The app's top-level tabs. */
export type TabId = "trade" | "regex";
