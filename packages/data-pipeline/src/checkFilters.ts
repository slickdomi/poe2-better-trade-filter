import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FiltersOutput } from "./types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILTERS_PATH = path.resolve(HERE, "../../web/src/data/filters.json");
const TRADE_ITEMS_PATH = path.resolve(HERE, "../raw-cache/trade-items.json");

interface CheckContext {
  data: FiltersOutput;
  /** Every base-type name the live trade site's own item catalog lists — see the item-names check below. */
  validItemNames: Set<string>;
}

type Check = (ctx: CheckContext) => string[] | void;

/**
 * Assertion checks against the generated filters.json — not a unit-test
 * framework (deliberately: this project takes on no new dependencies for
 * this), just a script that fails loudly (non-zero exit) when the pipeline's
 * output violates an invariant we've verified by hand at some point. Run via
 * `npm run check` (data-pipeline), or automatically at the end of `npm run
 * fetch`. Each check returns a list of human-readable failure messages; an
 * empty/undefined return means it passed.
 */
const checks: Record<string, Check> = {
  "every eligibility/uniqueEligibility/eligibilityByItemName id resolves to a real stat"({ data }) {
    const statIds = new Set(data.stats.map((s) => s.id));
    const failures: string[] = [];
    for (const [source, byKey] of [
      ["eligibility", data.eligibility],
      ["uniqueEligibility", data.uniqueEligibility],
      ["eligibilityByItemName", data.eligibilityByItemName],
    ] as const) {
      for (const [key, ids] of Object.entries(byKey)) {
        for (const id of ids) {
          if (!statIds.has(id)) failures.push(`${source}["${key}"] references unknown stat id "${id}"`);
        }
      }
    }
    return failures;
  },

  "uniqueEligibility never overlaps eligibility for the same category"({ data }) {
    const failures: string[] = [];
    for (const [categoryId, uniqueIds] of Object.entries(data.uniqueEligibility)) {
      const normalIds = new Set(data.eligibility[categoryId] ?? []);
      for (const id of uniqueIds) {
        if (normalIds.has(id)) {
          failures.push(`"${id}" is in both eligibility and uniqueEligibility for "${categoryId}"`);
        }
      }
    }
    return failures;
  },

  "every category has at least one eligible modifier (normal or unique)"({ data }) {
    const failures: string[] = [];
    for (const cat of data.categories) {
      const count = (data.eligibility[cat.id]?.length ?? 0) + (data.uniqueEligibility[cat.id]?.length ?? 0);
      if (count === 0) failures.push(`category "${cat.id}" (${cat.text}) has zero eligible modifiers`);
    }
    return failures;
  },

  "category and stat counts haven't collapsed"({ data }) {
    const failures: string[] = [];
    if (data.categories.length < 30) failures.push(`only ${data.categories.length} categories (expected >= 30)`);
    if (data.stats.length < 900) failures.push(`only ${data.stats.length} stats (expected >= 900)`);
    return failures;
  },

  // Regression guard for the bug fixed by scraping poe2db's unique-item list:
  // RePoE's own data only modeled *some* uniques' hardcoded mods (via an
  // optional pseudo-base-item entry), so "# Intelligence Requirement"
  // resolved to Helmet but silently missed the real One- and Two-Handed Mace
  // uniques ("Mjölner"/"Chober Chaber") that also roll it — confirmed live
  // against the official trade site before this fix. If this regresses, the
  // poe2db unique-item scrape/merge is broken again.
  "unique-only Intelligence Requirement covers the confirmed weapon + armour bases"({ data }) {
    const stat = data.stats.find((s) => s.text === "# Intelligence Requirement");
    if (!stat) return [`could not find the "# Intelligence Requirement" stat at all`];
    const expectedCategories = ["weapon.onemace", "weapon.twomace", "armour.helmet"];
    return expectedCategories
      .filter((categoryId) => !data.uniqueEligibility[categoryId]?.includes(stat.id))
      .map((categoryId) => `"${stat.id}" missing from uniqueEligibility["${categoryId}"]`);
  },

  // Regression guard for the (separate, earlier) poe2db Genesis Tree /
  // Otherworldly integration — confirms the scrape->merge pipeline for that
  // feature is still wired up, using one specific stat spot-checked by hand.
  "poe2db Genesis Tree mods still reach Ring eligibility"({ data }) {
    const stat = data.stats.find((s) => s.text === "# to maximum number of Elemental Infusions");
    if (!stat) return [`could not find the "# to maximum number of Elemental Infusions" stat at all`];
    if (!data.eligibility["accessory.ring"]?.includes(stat.id)) {
      return [`"${stat.id}" missing from eligibility["accessory.ring"]`];
    }
  },

  // Regression guard for the local-vs-global stat collision (see
  // matchStatIds.ts): trade lists "# to maximum Energy Shield" twice — plain
  // for the global character stat an amulet grants, and suffixed "(Local)"
  // for a body armour's own Energy Shield — while RePoE gives both the exact
  // same display text. A text-only join put the global id on every armour
  // category, offering a filter no body armour can ever match (trade indexes
  // their Energy Shield under the local id) and no way to pick the local one.
  // Each category must end up with exactly the twin its items really roll.
  "maximum Energy Shield resolves to the local/global variant each category actually rolls"({ data }) {
    const explicitStat = (text: string) => data.stats.find((s) => s.text === text && s.type === "explicit");
    const local = explicitStat("# to maximum Energy Shield (Local)");
    const global = explicitStat("# to maximum Energy Shield");
    if (!local || !global) return [`could not find both "# to maximum Energy Shield" variants in stats`];

    const failures: string[] = [];
    const eligibleAnywhere = (categoryId: string, statId: string) =>
      (data.eligibility[categoryId] ?? []).includes(statId) ||
      (data.uniqueEligibility[categoryId] ?? []).includes(statId);

    // Every category whose items carry Energy Shield as their own property.
    for (const categoryId of ["armour.chest", "armour.helmet", "armour.gloves", "armour.boots", "armour.focus"]) {
      if (!data.eligibility[categoryId]?.includes(local.id)) {
        failures.push(`"${local.id}" (local) missing from eligibility["${categoryId}"]`);
      }
      if (eligibleAnywhere(categoryId, global.id)) {
        failures.push(`"${global.id}" (global) wrongly offered on "${categoryId}"`);
      }
    }
    // ...and the other direction: an amulet's Energy Shield really is global.
    if (!data.eligibility["accessory.amulet"]?.includes(global.id)) {
      failures.push(`"${global.id}" (global) missing from eligibility["accessory.amulet"]`);
    }
    return failures;
  },

  // Regression guard for Time-Lost (radius) jewels (see
  // resolveRadiusJewelStatId): RePoE gives their mods the plain wording, so a
  // text-only join offered "Minions deal #% increased Damage", which trade
  // never indexes a Time-Lost jewel under, and not "Small Passive Skills in
  // Radius also grant Minions deal #% increased Damage", which it does. Both
  // share the "Jewel" category, so the per-base-name pools must tell them apart.
  "Time-Lost jewels offer the radius version of a mod, regular jewels the plain one"({ data }) {
    const explicitStat = (text: string) => data.stats.find((s) => s.text === text && s.type === "explicit");
    const radius = explicitStat("Small Passive Skills in Radius also grant Minions deal #% increased Damage");
    const plain = explicitStat("Minions deal #% increased Damage");
    if (!radius || !plain) return [`could not find both "Minions deal #% increased Damage" variants in stats`];

    const failures: string[] = [];
    if (!data.eligibility.jewel?.includes(radius.id)) {
      failures.push(`"${radius.id}" (radius) missing from eligibility["jewel"]`);
    }
    const expectations: [base: string, offered: typeof radius, notOffered: typeof radius][] = [
      ["Time-Lost Sapphire", radius, plain],
      ["Sapphire", plain, radius],
    ];
    for (const [base, offered, notOffered] of expectations) {
      const ids = data.eligibilityByItemName[base] ?? [];
      if (!ids.includes(offered.id)) failures.push(`"${offered.text}" missing from eligibilityByItemName["${base}"]`);
      if (ids.includes(notOffered.id)) failures.push(`"${notOffered.text}" wrongly offered on "${base}"`);
    }
    return failures;
  },

  // Regression guard for dropZeroValuedMarkerStats (parse.ts): RePoE gave
  // every Precursor Tablet league mod a hidden extra stat fixed at [0..0]
  // (e.g. TowerBreachHivebloodQuantity gained
  // "breach_additional_core_league_level"), which made each one look
  // multi-stat, so all of them were skipped and map.tablet lost ~70 mods.
  "Precursor Tablet league mods survive RePoE's zero-valued marker stats"({ data }) {
    const stat = data.stats.find((s) => s.text === "#% increased Quantity of Hiveblood found in Map" && s.type === "explicit");
    if (!stat) return [`could not find the "#% increased Quantity of Hiveblood found in Map" stat at all`];
    if (!data.eligibility["map.tablet"]?.includes(stat.id)) {
      return [`"${stat.id}" missing from eligibility["map.tablet"]`];
    }
  },

  // Regression guard for sourcing ordinary mods from poe2db's per-type pages
  // (poe2db/loadPoe2dbMods.ts): a mod granting more than one value, like a
  // bow's flat "Adds (4—6) to (7—11) Physical Damage", can't be matched from
  // RePoE's data at all (multi-stat mods are skipped there), so bows used to
  // offer no flat damage filter whatsoever.
  "weapons offer flat added damage (multi-value mods)"({ data }) {
    const stat = data.stats.find((s) => s.text === "Adds # to # Physical Damage" && s.type === "explicit");
    if (!stat) return [`could not find the "Adds # to # Physical Damage" stat at all`];
    if (!data.eligibility["weapon.bow"]?.includes(stat.id)) return [`"${stat.id}" missing from eligibility["weapon.bow"]`];
  },

  // Regression guard for the per-class local/global rule poe2db-sourced mods
  // rely on (resolvePoe2dbText.ts): poe2db's text doesn't say whether "+# to
  // Accuracy Rating" is a weapon's own (trade's "(Local)" twin) or a global
  // stat, so getting the rule wrong silently offers a filter no item matches.
  "weapon Accuracy/Attack Speed resolve to the local twin, gloves' and helmets' to the global one"({ data }) {
    const explicitStat = (text: string) => data.stats.find((s) => s.text === text && s.type === "explicit");
    const failures: string[] = [];
    const expectations: [categoryId: string, offered: string, notOffered: string][] = [
      ["weapon.bow", "#% increased Attack Speed (Local)", "#% increased Attack Speed"],
      ["weapon.bow", "# to Accuracy Rating (Local)", "# to Accuracy Rating"],
      ["armour.gloves", "#% increased Attack Speed", "#% increased Attack Speed (Local)"],
      ["armour.gloves", "# to Accuracy Rating", "# to Accuracy Rating (Local)"],
      ["armour.helmet", "# to Accuracy Rating", "# to Accuracy Rating (Local)"],
    ];
    for (const [categoryId, offered, notOffered] of expectations) {
      const ids = data.eligibility[categoryId] ?? [];
      const yes = explicitStat(offered), no = explicitStat(notOffered);
      if (!yes || !ids.includes(yes.id)) failures.push(`"${offered}" missing from eligibility["${categoryId}"]`);
      if (no && ids.includes(no.id)) failures.push(`"${notOffered}" wrongly offered on "${categoryId}"`);
    }
    return failures;
  },

  // Regression guard for two ways poe2db-sourced tiers went wrong once
  // (loadPoe2dbMods.ts): the same mod listed on every page of a class
  // (Helmets_str, Helmets_int, ...) counted once per page, and a hybrid
  // mod's Life line ("Armour% + Life") was taken as a Life tier — helmet
  // "# to maximum Life" showed 36 tiers of 7–10, 11–19, ... A ladder listing
  // the same tier twice is the symptom either way.
  "no tier ladder lists the same tier twice"({ data }) {
    const failures: string[] = [];
    for (const stat of data.stats) {
      for (const group of stat.tierGroups ?? []) {
        const seen = new Set<string>();
        for (const t of group.tiers) {
          const key = `${t.requiredLevel}:${t.min}-${t.max}`;
          if (seen.has(key)) {
            failures.push(`"${stat.text}" (${group.source}${group.categoryIds ? ` ${group.categoryIds.join(",")}` : ""}) repeats tier ${key}`);
            break;
          }
          seen.add(key);
        }
      }
    }
    return failures;
  },

  // Regression guard for the per-category prefix/suffix (parse.ts's
  // resolveAffixTypes): the game puts the same stat in different slots on
  // different item types, and a single value per stat had to pick one — so
  // the badge and the 3-prefix/3-suffix cap were wrong on the others.
  "a stat's prefix/suffix slot is settled per item type where the game differs"({ data }) {
    const stat = data.stats.find((s) => s.text === "# to Level of all Minion Skills" && s.type === "explicit");
    if (!stat) return [`could not find the "# to Level of all Minion Skills" stat at all`];
    const expected: [categoryId: string, slot: "prefix" | "suffix"][] = [
      ["armour.helmet", "suffix"],
      ["accessory.amulet", "suffix"],
      ["weapon.sceptre", "prefix"],
    ];
    return expected
      .filter(([categoryId, slot]) => stat.affixTypeByCategory?.[categoryId] !== slot)
      .map(([categoryId, slot]) => `"${stat.text}" should be a ${slot} on "${categoryId}", got ${stat.affixTypeByCategory?.[categoryId] ?? stat.affixType ?? "none"}`);
  },

  // Regression guard for the currency mod pools added with the Conquerors of
  // Wraeclast release (loadPoe2dbMods.ts's CURRENCY_POOLS): each one's mods
  // reach its item type, under a tier ladder titled as poe2db titles the pool.
  "currency mod pools reach their item types under their own tier ladders"({ data }) {
    const expected: [source: string, categoryId: string][] = [
      ["Thrud's Might", "weapon.bow"],
      ["Vorana's Carnage", "armour.helmet"],
      ["Medved's Tending", "armour.chest"],
      ["Kolr's Hunt", "armour.gloves"],
      ["Katla's Gloom", "armour.gloves"],
      ["Uhtred's Sidereus", "armour.boots"],
      ["Liquid Emotions", "jewel"],
    ];
    return expected
      .filter(([source, categoryId]) => {
        const eligible = new Set(data.eligibility[categoryId] ?? []);
        return !data.stats.some((s) => eligible.has(s.id) && s.tierGroups?.some((g) => g.source === source));
      })
      .map(([source, categoryId]) => `no stat eligible on "${categoryId}" has a "${source}" tier ladder`);
  },

  // Regression guard for item classes being renamed or split upstream: RePoE
  // split "Shield" into TowerShield/CrestShield/Targe, and shields silently
  // lost every base name and modifier. A category listing no base type is the
  // symptom, so is one of the three shield kinds going missing.
  "every category lists base types, shields from every shield kind"({ data }) {
    const failures = data.categories
      .filter((c) => (data.itemNamesByCategory[c.id] ?? []).length === 0)
      .map((c) => `category "${c.id}" (${c.text}) lists no base types`);
    const shields = data.itemNamesByCategory["armour.shield"] ?? [];
    for (const kind of ["Tower Shield", "Crest Shield", "Targe"]) {
      if (!shields.some((name) => name.endsWith(kind))) failures.push(`no "... ${kind}" base in itemNamesByCategory["armour.shield"]`);
    }
    return failures;
  },

  // Regression guard for the weapon types that shipped with the Conquerors of
  // Wraeclast release (categoryItemClasses.ts): each has its own category, and
  // its base types include ones RePoE didn't know at launch (from poe2db's pages).
  "Swords, Daggers and Traps have their own categories and base types"({ data }) {
    const failures: string[] = [];
    const ids = new Set(data.categories.map((c) => c.id));
    for (const id of ["weapon.dagger", "weapon.onesword", "weapon.twosword", "weapon.trap"]) {
      if (!ids.has(id)) failures.push(`category "${id}" missing`);
    }
    if (!data.itemNamesByCategory["weapon.twosword"]?.includes("Claymore")) {
      failures.push(`"Claymore" missing from itemNamesByCategory["weapon.twosword"]`);
    }
    return failures;
  },

  // A Verisium Alloy is the only way some stats reach an item type ("+# to
  // all Attributes" on a dagger, through Transcendent Alloy), and the app
  // tags them with it. Where the stat also rolls normally (rings), no tag.
  "stats only a Verisium Alloy brings are tagged with it, and only there"({ data }) {
    const failures: string[] = [];
    const statByText = (text: string) => data.stats.find((s) => s.group === "Explicit" && s.text === text);
    const expected: [text: string, categoryId: string, alloy: string | undefined][] = [
      ["# to all Attributes", "weapon.dagger", "Transcendent Alloy"],
      ["# to all Attributes", "accessory.ring", undefined],
      ["#% increased Attack Speed", "accessory.ring", "Swift Alloy"],
      ["# to Spirit", "armour.boots", "Mystic Alloy"],
    ];
    for (const [text, categoryId, alloy] of expected) {
      const stat = statByText(text);
      if (!stat) {
        failures.push(`explicit "${text}" not found`);
        continue;
      }
      if (!data.eligibility[categoryId]?.includes(stat.id)) failures.push(`"${text}" not eligible on "${categoryId}"`);
      const tagged = stat.alloyOnlyByCategory?.[categoryId];
      if (alloy ? !tagged?.includes(alloy) : tagged) {
        failures.push(`"${text}" on "${categoryId}": alloys ${JSON.stringify(tagged ?? [])}, expected ${alloy ?? "none"}`);
      }
    }
    if (!data.stats.some((s) => s.tierGroups?.some((g) => g.source === "Mystic Alloy"))) {
      failures.push(`no "Mystic Alloy" tier ladder`);
    }
    return failures;
  },

  // Regression guard for the fix that filters itemNamesByCategory against the
  // live trade catalog: RePoE marks 200+ base items "released" (dev-only
  // "[DNT]" placeholders, retired bases, etc.) that were never actually
  // obtainable in PoE2 — "Anima Quarterstaff" was the one spotted live in the
  // item-name picker. If this regresses, buildItemNamesByCategory stopped
  // filtering against trade-items.json again.
  "itemNamesByCategory only lists base types the live trade catalog actually has"({ data, validItemNames }) {
    const failures: string[] = [];
    for (const [categoryId, names] of Object.entries(data.itemNamesByCategory)) {
      for (const name of names) {
        if (!validItemNames.has(name)) failures.push(`itemNamesByCategory["${categoryId}"] has stray base "${name}"`);
      }
    }
    return failures;
  },
};

async function main() {
  const raw = await readFile(FILTERS_PATH, "utf8");
  const data = JSON.parse(raw) as FiltersOutput;
  const tradeItems = JSON.parse(await readFile(TRADE_ITEMS_PATH, "utf8")) as {
    result: { entries: { type?: string }[] }[];
  };
  const validItemNames = new Set(tradeItems.result.flatMap((g) => g.entries.flatMap((e) => (e.type ? [e.type] : []))));
  const ctx: CheckContext = { data, validItemNames };

  let failedCount = 0;
  for (const [name, check] of Object.entries(checks)) {
    const failures = check(ctx) ?? [];
    if (failures.length === 0) {
      console.log(`  ok  ${name}`);
    } else {
      failedCount++;
      console.log(`FAIL  ${name}`);
      for (const f of failures.slice(0, 10)) console.log(`        - ${f}`);
      if (failures.length > 10) console.log(`        ... and ${failures.length - 10} more`);
    }
  }

  if (failedCount > 0) {
    console.error(`\n${failedCount} check(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log(`\nall checks passed.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
