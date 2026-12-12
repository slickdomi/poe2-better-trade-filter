import { beforeEach, describe, expect, it } from "vitest";
import filtersJson from "../data/filters.json";
import { deriveState } from "../state/derive";
import type { FiltersData, QuerySnapshot, RegexSnapshot } from "../state/types";
import { checkSavedEntry, currentDataLeagues, snapshotForCurrentData, stepsForCurrentData } from "./previousLeague";
import { buildRegex } from "./regex";
import { regexQueryStore, tradeQueryStore, type SavedEntry } from "./savedQueries";
import { migrateQuerySnapshot, migrateRegexSnapshot } from "./schemaVersion";
import { buildTradeQueryPayload } from "./tradeUrl";
import forbiddenRitesQueries from "./fixtures/forbidden-rites.saved-queries.json";
import forbiddenRitesRegexes from "./fixtures/forbidden-rites.saved-regexes.json";

/**
 * Saved data exported by the app while it shipped the Forbidden Rites /
 * Runes of Aldur game data, every id in it taken from that data. Run against
 * whatever data the app ships now, it must still import, load and build a
 * search, and be marked as from a previous league.
 *
 * When a league's data is replaced, add an export from the outgoing league
 * here as well. That keeps every past league's saved data under test.
 */
const data = filtersJson as FiltersData;
const DERIVE_OPTIONS = { enforceAffixCap: true, includeUniqueMods: false };

const statIds = new Set(data.stats.map((s) => s.id));
const leagueIds = new Set(data.leagues.map((l) => l.id));
const isHardcore = (league: string) => /^HC\b|hardcore/i.test(league);

beforeEach(() => {
  localStorage.clear();
});

function importedTradeQueries(): SavedEntry<QuerySnapshot>[] {
  tradeQueryStore.importFromJson(JSON.stringify(forbiddenRitesQueries));
  return tradeQueryStore.list();
}

function importedRegexes(): SavedEntry<RegexSnapshot>[] {
  regexQueryStore.importFromJson(JSON.stringify(forbiddenRitesRegexes));
  return regexQueryStore.list();
}

describe("saved data from a previous league", () => {
  it("imports whole, folders included, every entry marked as from a previous league", () => {
    const queries = importedTradeQueries();
    const regexes = importedRegexes();
    expect(queries).toHaveLength(forbiddenRitesQueries.queries.length);
    expect(regexes).toHaveLength(forbiddenRitesRegexes.queries.length);
    expect(tradeQueryStore.listFolders().map((f) => f.name)).toEqual(["Endgame"]);
    expect(regexQueryStore.listFolders().map((f) => f.name)).toEqual(["Mapping"]);
    for (const entry of [...queries, ...regexes]) {
      expect(checkSavedEntry(entry, data).previousLeague, entry.name).toBe(true);
    }
  });

  it("every trade query loads against the current data and builds a search the trade site accepts", () => {
    for (const saved of importedTradeQueries()) {
      const query = snapshotForCurrentData(saved, data);
      expect(stepsForCurrentData(query.steps, data).leftOut, saved.name).toEqual([]);
      expect(leagueIds.has(query.league), `${saved.name}: league ${query.league}`).toBe(true);
      expect(isHardcore(query.league), `${saved.name}: hardcore kept`).toBe(isHardcore(saved.league));

      const derived = deriveState(query.steps, data, { ...DERIVE_OPTIONS, enforceAffixCap: query.enforceAffixCap });
      const payload = buildTradeQueryPayload(derived, query.status, query.buyoutPrice);
      const sentStatIds = (payload.stats as { filters: { id: string }[] }[]).flatMap((g) => g.filters.map((f) => f.id));
      expect(sentStatIds.filter((id) => !statIds.has(id)), saved.name).toEqual([]);
      expect(() => JSON.stringify(payload)).not.toThrow();
    }
  });

  it("every regex loads against the current data and still builds", () => {
    for (const saved of importedRegexes()) {
      const regex = snapshotForCurrentData(saved, data);
      expect(stepsForCurrentData(regex.steps, data).leftOut, saved.name).toEqual([]);
      const derived = deriveState(regex.steps, data, DERIVE_OPTIONS);
      expect(derived.chosenStats.every((s) => statIds.has(s.statId)), saved.name).toBe(true);
      expect(typeof buildRegex(derived, data).regex).toBe("string");
    }
  });

  it("keeps what the current data still has and reports what it left out", () => {
    const byName = new Map(importedTradeQueries().map((q) => [q.name, q]));
    const currentLeague = currentDataLeagues(data).find((id) => !isHardcore(id));

    const gloves = byName.get("Gloves: bleed chance, life, fire res")!;
    expect(snapshotForCurrentData(gloves, data).steps).toEqual([
      { kind: "category", categoryId: "armour.gloves" },
      { kind: "stat", statId: "explicit.stat_3299347043", min: 60 },
      { kind: "stat", statId: "explicit.stat_3372524247", min: 30 },
      { kind: "misc", group: "reqFilters", filterId: "lvl", value: { max: 70 } },
    ]);
    expect(checkSavedEntry(gloves, data).changes).toEqual([
      "1 modifier no longer exists and is left out",
      `Runes of Aldur has ended, so it searches ${currentLeague} instead`,
    ]);

    // The base type is gone; its Count group and the modifiers in it stay.
    const chest = snapshotForCurrentData(byName.get("HC chest: Armoured Vest, life, any res")!, data);
    expect(chest.steps.map((s) => s.kind)).toEqual(["category", "stat", "statSection", "stat", "stat"]);
    const chestDerived = deriveState(chest.steps, data, DERIVE_OPTIONS);
    expect(chestDerived.chosenItemName).toBeUndefined();
    expect(chestDerived.statSections.find((s) => s.type === "count")?.stats).toHaveLength(2);

    // Standard is permanent: only the Gold property goes.
    const waystones = byName.get("Standard waystones: pack size, gold")!;
    expect(snapshotForCurrentData(waystones, data).league).toBe("Standard");
    expect(checkSavedEntry(waystones, data).changes).toEqual(["1 item property no longer exists and is left out"]);

    // Nothing in it is gone: only the league moves, and the unticked modifier stays unticked.
    const crossbow = byName.get("Crossbow: physical damage")!;
    expect(snapshotForCurrentData(crossbow, data).steps).toEqual(crossbow.steps);
    expect(checkSavedEntry(crossbow, data).changes).toEqual([
      `Forbidden Rites has ended, so it searches ${currentLeague} instead`,
    ]);
  });

  it("a regex whose only modifier is gone still loads, as just its item type", () => {
    const jewel = importedRegexes().find((r) => r.name === "Jewel: crossbow attack speed")!;
    expect(snapshotForCurrentData(jewel, data).steps).toEqual([{ kind: "category", categoryId: "jewel" }]);
    expect(checkSavedEntry(jewel, data).changes).toEqual(["1 modifier no longer exists and is left out"]);
  });

  it("a link shared during the previous league opens the same way as the saved entry", () => {
    // A link carries just the snapshot (?f= / ?r=), not the saved entry around it.
    const [entry] = forbiddenRitesQueries.queries;
    const fromLink = migrateQuerySnapshot({
      league: entry.league,
      status: entry.status,
      buyoutPrice: entry.buyoutPrice,
      enforceAffixCap: entry.enforceAffixCap,
      includeUniqueMods: entry.includeUniqueMods,
      steps: entry.steps,
      v: entry.v,
    });
    expect(fromLink).not.toBeNull();
    const saved = importedTradeQueries().find((q) => q.name === entry.name)!;
    const opened = snapshotForCurrentData(fromLink!, data);
    expect(opened.steps).toEqual(snapshotForCurrentData(saved, data).steps);
    expect(opened.league).toBe(snapshotForCurrentData(saved, data).league);

    const [regexEntry] = forbiddenRitesRegexes.queries;
    const regexFromLink = migrateRegexSnapshot({
      enforceAffixCap: regexEntry.enforceAffixCap,
      includeUniqueMods: regexEntry.includeUniqueMods,
      steps: regexEntry.steps,
      v: regexEntry.v,
    });
    expect(regexFromLink).not.toBeNull();
    expect(stepsForCurrentData(snapshotForCurrentData(regexFromLink!, data).steps, data).leftOut).toEqual([]);
  });
});
