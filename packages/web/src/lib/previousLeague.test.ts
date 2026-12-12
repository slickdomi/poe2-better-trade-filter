import { describe, expect, it } from "vitest";
import type { FiltersData, Step, TradeStatEntry } from "../state/types";
import {
  checkSavedEntry,
  currentDataLeagues,
  isFromPreviousLeague,
  leagueForCurrentData,
  snapshotForCurrentData,
  stepsForCurrentData,
} from "./previousLeague";

function stat(id: string, text: string): TradeStatEntry {
  return { id, text, type: "explicit", group: "Explicit" };
}

/**
 * The data a new league's update ships. Compared with the league before it,
 * the "stat.bleed" modifier, the "Armoured Vest" base, the Gold waystone
 * property, the "Ritual Tablet" item-type choice and the "map.legacy" item
 * type are gone.
 */
function currentData(): FiltersData {
  return {
    generatedAt: "2026-12-12T00:00:00.000Z",
    leagues: [
      { id: "Conquerors of Wraeclast", text: "Conquerors of Wraeclast" },
      { id: "HC Conquerors of Wraeclast", text: "HC Conquerors of Wraeclast" },
      { id: "Standard", text: "Standard" },
      { id: "Hardcore", text: "Hardcore" },
    ],
    categories: [
      { id: "armour.chest", text: "Body Armour" },
      { id: "armour.gloves", text: "Gloves" },
      { id: "map.waystone", text: "Waystone" },
    ],
    stats: [stat("stat.life", "+# to maximum Life"), stat("stat.fireres", "+#% to Fire Resistance")],
    eligibility: {
      "armour.chest": ["stat.life", "stat.fireres"],
      "armour.gloves": ["stat.life", "stat.fireres"],
      "map.waystone": [],
    },
    uniqueEligibility: {},
    eligibilityByItemName: {},
    itemNamesByCategory: { "armour.chest": ["Plate Vest"], "armour.gloves": ["Stocky Mitts"], "map.waystone": [] },
    itemFilters: [
      {
        id: "category",
        text: "Item Category",
        options: [
          { id: "map.waystone", text: "Waystone" },
          { id: "map.tablet", text: "Tablet" },
        ],
      },
    ],
    reqFilters: [{ id: "lvl", text: "Level", minMax: true }],
    reqFilterIdsByCategory: {},
    miscFilters: [],
    miscFilterIdsByCategory: {},
    equipmentFilters: [],
    equipmentFilterIdsByCategory: {},
    mapFilters: [{ id: "map_packsize", text: "Pack Size", minMax: true }],
    mapFilterIdsByCategory: { "map.waystone": ["map_packsize"] },
  };
}

describe("which league saved data belongs to", () => {
  it("the current data's leagues are its temporary ones, softcore and hardcore, not Standard or Hardcore", () => {
    expect(currentDataLeagues(currentData())).toEqual(["Conquerors of Wraeclast", "HC Conquerors of Wraeclast"]);
  });

  it("is the current league when any of the leagues it was saved during still runs", () => {
    expect(isFromPreviousLeague(["Conquerors of Wraeclast", "HC Conquerors of Wraeclast"], currentData())).toBe(false);
    // An event that ended while its main league goes on doesn't make it old.
    expect(isFromPreviousLeague(["Some Event", "Conquerors of Wraeclast"], currentData())).toBe(false);
  });

  it("is a previous league once every league it was saved during has ended", () => {
    expect(isFromPreviousLeague(["Forbidden Rites", "HC Forbidden Rites"], currentData())).toBe(true);
  });

  it("is a previous league when it carries no stamp (saved before stamping existed)", () => {
    expect(isFromPreviousLeague(undefined, currentData())).toBe(true);
  });

  it("saved between leagues (only Standard and Hardcore running) is a previous league once a new one starts", () => {
    expect(isFromPreviousLeague([], currentData())).toBe(true);
    const betweenLeagues = { leagues: [{ id: "Standard", text: "Standard" }] };
    expect(isFromPreviousLeague([], betweenLeagues)).toBe(false);
  });
});

describe("leagueForCurrentData", () => {
  it("keeps a league trade still lists, permanent ones included", () => {
    expect(leagueForCurrentData("Conquerors of Wraeclast", currentData())).toBe("Conquerors of Wraeclast");
    expect(leagueForCurrentData("Standard", currentData())).toBe("Standard");
    expect(leagueForCurrentData("Hardcore", currentData())).toBe("Hardcore");
  });

  it("moves an ended league to the current one of the same kind", () => {
    expect(leagueForCurrentData("Forbidden Rites", currentData())).toBe("Conquerors of Wraeclast");
    expect(leagueForCurrentData("HC Forbidden Rites", currentData())).toBe("HC Conquerors of Wraeclast");
  });

  it("falls back to Standard or Hardcore when no temporary league runs", () => {
    const betweenLeagues = {
      leagues: [
        { id: "Standard", text: "Standard" },
        { id: "Hardcore", text: "Hardcore" },
      ],
    };
    expect(leagueForCurrentData("Forbidden Rites", betweenLeagues)).toBe("Standard");
    expect(leagueForCurrentData("HC Forbidden Rites", betweenLeagues)).toBe("Hardcore");
  });
});

describe("stepsForCurrentData", () => {
  const sectionId = "section-1";
  const savedSteps: Step[] = [
    { kind: "category", categoryId: "armour.chest" },
    { kind: "itemName", name: "Armoured Vest" },
    { kind: "stat", statId: "stat.life", min: 100 },
    { kind: "stat", statId: "stat.bleed", min: 20 },
    { kind: "statSection", sectionId, type: "count", min: 1 },
    { kind: "stat", statId: "stat.fireres", sectionId, min: 30 },
    { kind: "misc", group: "reqFilters", filterId: "lvl", value: { max: 70 } },
    { kind: "misc", group: "mapFilters", filterId: "map_gold", value: { min: 15 } },
  ];

  it("keeps every step the current data still has, in the saved order, with its values", () => {
    expect(stepsForCurrentData(savedSteps, currentData()).steps).toEqual([
      { kind: "category", categoryId: "armour.chest" },
      { kind: "stat", statId: "stat.life", min: 100 },
      { kind: "statSection", sectionId, type: "count", min: 1 },
      { kind: "stat", statId: "stat.fireres", sectionId, min: 30 },
      { kind: "misc", group: "reqFilters", filterId: "lvl", value: { max: 70 } },
    ]);
  });

  it("reports each step it leaves out", () => {
    expect(stepsForCurrentData(savedSteps, currentData()).leftOut).toEqual([
      { kind: "baseType", id: "Armoured Vest" },
      { kind: "modifier", id: "stat.bleed" },
      { kind: "property", id: "map_gold" },
    ]);
  });

  it("leaves out an item type that's gone", () => {
    const { steps, leftOut } = stepsForCurrentData([{ kind: "category", categoryId: "map.legacy" }], currentData());
    expect(steps).toEqual([]);
    expect(leftOut).toEqual([{ kind: "category", id: "map.legacy" }]);
  });

  it("leaves out a choice-type property whose saved choice is gone, keeping one whose choice remains", () => {
    const { steps, leftOut } = stepsForCurrentData(
      [
        { kind: "misc", group: "itemFilters", filterId: "category", value: { option: "map.ritualtablet" } },
        { kind: "misc", group: "itemFilters", filterId: "category", value: { option: "map.tablet" } },
      ],
      currentData(),
    );
    expect(steps).toEqual([{ kind: "misc", group: "itemFilters", filterId: "category", value: { option: "map.tablet" } }]);
    expect(leftOut).toEqual([{ kind: "property", id: "category" }]);
  });

  it("leaves current data untouched", () => {
    const current: Step[] = [
      { kind: "category", categoryId: "armour.gloves" },
      { kind: "itemName", name: "Stocky Mitts" },
      { kind: "stat", statId: "stat.life", disabled: true },
    ];
    expect(stepsForCurrentData(current, currentData())).toEqual({ steps: current, leftOut: [] });
  });
});

describe("snapshotForCurrentData (what loading a saved entry or link does)", () => {
  it("a trade query: left-out steps dropped, an ended league moved, everything else as saved", () => {
    const saved = {
      league: "HC Forbidden Rites",
      status: "online" as const,
      buyoutPrice: { currency: "divine", max: 2 },
      enforceAffixCap: false,
      includeUniqueMods: true,
      steps: [
        { kind: "category", categoryId: "armour.gloves" },
        { kind: "stat", statId: "stat.bleed" },
      ] as Step[],
    };
    expect(snapshotForCurrentData(saved, currentData())).toEqual({
      ...saved,
      league: "HC Conquerors of Wraeclast",
      steps: [{ kind: "category", categoryId: "armour.gloves" }],
    });
  });

  it("a regex: no league is added", () => {
    const saved = { enforceAffixCap: true, includeUniqueMods: false, steps: [{ kind: "stat", statId: "stat.bleed" }] as Step[] };
    expect(snapshotForCurrentData(saved, currentData())).toEqual({ ...saved, steps: [] });
  });
});

describe("checkSavedEntry (what the saved list shows)", () => {
  it("a previous-league entry is marked, with what loading it changes", () => {
    const check = checkSavedEntry(
      {
        league: "Forbidden Rites",
        steps: [
          { kind: "category", categoryId: "armour.chest" },
          { kind: "itemName", name: "Armoured Vest" },
          { kind: "stat", statId: "stat.bleed" },
          { kind: "stat", statId: "stat.oldres" },
        ],
      },
      currentData(),
    );
    expect(check).toEqual({
      previousLeague: true,
      changes: [
        "1 base type and 2 modifiers no longer exist and are left out",
        "Forbidden Rites has ended, so it searches Conquerors of Wraeclast instead",
      ],
    });
  });

  it("a previous-league entry that loads unchanged is still marked, with nothing to report", () => {
    const check = checkSavedEntry(
      { league: "Standard", steps: [{ kind: "stat", statId: "stat.life" }], dataLeagues: ["Forbidden Rites"] },
      currentData(),
    );
    expect(check).toEqual({ previousLeague: true, changes: [] });
  });

  it("a current-league entry isn't marked", () => {
    const check = checkSavedEntry(
      { steps: [{ kind: "stat", statId: "stat.life" }], dataLeagues: ["Conquerors of Wraeclast", "HC Conquerors of Wraeclast"] },
      currentData(),
    );
    expect(check).toEqual({ previousLeague: false, changes: [] });
  });

  it("a current-league entry still reports a step a mid-league data update removed", () => {
    const check = checkSavedEntry(
      { steps: [{ kind: "stat", statId: "stat.bleed" }], dataLeagues: ["Conquerors of Wraeclast"] },
      currentData(),
    );
    expect(check).toEqual({ previousLeague: false, changes: ["1 modifier no longer exists and is left out"] });
  });
});
