import { beforeEach, describe, expect, it } from "vitest";
import filtersJson from "../data/filters.json";
import { regexQueryStore, tradeQueryStore } from "./savedQueries";
import { checkSavedEntry, currentDataLeagues } from "./previousLeague";
import type { FiltersData, QuerySnapshot, RegexSnapshot } from "../state/types";

const {
  createFolder,
  deleteFolder,
  remove: deleteSavedQuery,
  exportToJson: exportSavedQueriesToJson,
  importFromJson: importSavedQueriesFromJson,
  listFolders,
  list: listSavedQueries,
  moveFolderToFolder,
  moveToFolder: moveQueryToFolder,
  renameFolder,
  rename: renameSavedQuery,
  save: saveQuery,
} = tradeQueryStore;

const BASE_SNAPSHOT: QuerySnapshot = {
  league: "Standard",
  status: "securable",
  buyoutPrice: { currency: "" },
  enforceAffixCap: true,
  includeUniqueMods: false,
  steps: [{ kind: "category", categoryId: "weapon" }],
};

beforeEach(() => {
  localStorage.clear();
});

describe("saveQuery / listSavedQueries", () => {
  it("saves and lists a query, newest first", () => {
    const a = saveQuery({ ...BASE_SNAPSHOT, name: "First" });
    const b = saveQuery({ ...BASE_SNAPSHOT, name: "Second", savedAt: "irrelevant" } as never);
    const names = listSavedQueries().map((q) => q.name);
    // Both saved "now" — order isn't the point here, presence and shape is.
    expect(names).toContain("First");
    expect(names).toContain("Second");
    expect(a.id).not.toBe(b.id);
  });

  it("defaults folderId to null when not specified", () => {
    saveQuery({ ...BASE_SNAPSHOT, name: "Root query" });
    expect(listSavedQueries()[0].folderId).toBeNull();
  });

  it("stamps the current schema version onto the saved record", () => {
    saveQuery({ ...BASE_SNAPSHOT, name: "Versioned" });
    const raw = JSON.parse(localStorage.getItem("poe2-better-trade:saved-queries")!);
    expect(raw.v).toBe(1);
    expect(raw.data[0].v).toBe(1);
  });
});

describe("deleteSavedQuery / renameSavedQuery / moveQueryToFolder", () => {
  it("deletes exactly the targeted query", () => {
    const a = saveQuery({ ...BASE_SNAPSHOT, name: "Keep" });
    const b = saveQuery({ ...BASE_SNAPSHOT, name: "Delete me" });
    deleteSavedQuery(b.id);
    const remaining = listSavedQueries();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe(a.id);
  });

  it("renames a query without touching anything else", () => {
    const q = saveQuery({ ...BASE_SNAPSHOT, name: "Old name" });
    renameSavedQuery(q.id, "New name");
    expect(listSavedQueries()[0].name).toBe("New name");
    expect(listSavedQueries()[0].league).toBe("Standard");
  });

  it("moves a query into a folder and back out", () => {
    const folder = createFolder("Weapons");
    const q = saveQuery({ ...BASE_SNAPSHOT, name: "Movable" });
    moveQueryToFolder(q.id, folder.id);
    expect(listSavedQueries()[0].folderId).toBe(folder.id);
    moveQueryToFolder(q.id, null);
    expect(listSavedQueries()[0].folderId).toBeNull();
  });
});

describe("folders", () => {
  it("creates nested folders", () => {
    const parent = createFolder("Parent");
    const child = createFolder("Child", parent.id);
    expect(listFolders()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: parent.id, parentId: null }),
        expect.objectContaining({ id: child.id, parentId: parent.id }),
      ]),
    );
  });

  it("renames a folder", () => {
    const f = createFolder("Typo");
    renameFolder(f.id, "Fixed");
    expect(listFolders()[0].name).toBe("Fixed");
  });

  it("reparents a folder via moveFolderToFolder", () => {
    const a = createFolder("A");
    const b = createFolder("B");
    moveFolderToFolder(b.id, a.id);
    expect(listFolders().find((f) => f.id === b.id)?.parentId).toBe(a.id);
  });

  it("refuses to nest a folder inside itself", () => {
    const a = createFolder("A");
    moveFolderToFolder(a.id, a.id);
    expect(listFolders().find((f) => f.id === a.id)?.parentId).toBeNull();
  });

  it("refuses to nest a folder inside its own descendant (cycle prevention)", () => {
    const grandparent = createFolder("Grandparent");
    const parent = createFolder("Parent", grandparent.id);
    const child = createFolder("Child", parent.id);
    // Moving grandparent into its own grandchild would create a cycle.
    moveFolderToFolder(grandparent.id, child.id);
    expect(listFolders().find((f) => f.id === grandparent.id)?.parentId).toBeNull();
  });

  it("allows a legitimate non-cyclical move between unrelated branches", () => {
    const a = createFolder("A");
    const b = createFolder("B");
    const aChild = createFolder("A-child", a.id);
    moveFolderToFolder(aChild.id, b.id);
    expect(listFolders().find((f) => f.id === aChild.id)?.parentId).toBe(b.id);
  });

  it("deleting a folder reparents its subfolders and queries to its own parent, rather than deleting them", () => {
    const parent = createFolder("Parent");
    const child = createFolder("Child", parent.id);
    const q = saveQuery({ ...BASE_SNAPSHOT, name: "In child folder", folderId: child.id });

    deleteFolder(child.id);

    expect(listFolders().find((f) => f.id === child.id)).toBeUndefined();
    expect(listFolders().find((f) => f.id === parent.id)).toBeDefined();
    expect(listSavedQueries().find((q2) => q2.id === q.id)?.folderId).toBe(parent.id);
  });

  it("deleting a top-level folder moves its contents to the top level", () => {
    const folder = createFolder("Top level");
    const q = saveQuery({ ...BASE_SNAPSHOT, name: "Orphaned", folderId: folder.id });
    deleteFolder(folder.id);
    expect(listSavedQueries().find((q2) => q2.id === q.id)?.folderId).toBeNull();
  });
});

describe("export / import", () => {
  it("round-trips queries and folders through export then import", () => {
    const folder = createFolder("Weapons");
    saveQuery({ ...BASE_SNAPSHOT, name: "Exported query", folderId: folder.id });

    const json = exportSavedQueriesToJson();
    localStorage.clear();
    const result = importSavedQueriesFromJson(json);

    expect(result).toEqual({ foldersImported: 1, queriesImported: 1 });
    const imported = listSavedQueries();
    expect(imported).toHaveLength(1);
    expect(imported[0].name).toBe("Exported query");
    const importedFolder = listFolders()[0];
    expect(importedFolder.name).toBe("Weapons");
    // folderId must be remapped to the *new* folder id, not the original.
    expect(imported[0].folderId).toBe(importedFolder.id);
    expect(imported[0].folderId).not.toBe(folder.id);
  });

  it("imports additively, never colliding with or replacing existing data", () => {
    saveQuery({ ...BASE_SNAPSHOT, name: "Already here" });
    const json = exportSavedQueriesToJson(); // exports just "Already here"
    saveQuery({ ...BASE_SNAPSHOT, name: "Added after export" });

    importSavedQueriesFromJson(json);

    const names = listSavedQueries().map((q) => q.name).sort();
    expect(names).toEqual(["Added after export", "Already here", "Already here"]);
  });

  it("importing the same file twice adds two independent copies", () => {
    saveQuery({ ...BASE_SNAPSHOT, name: "Dup me" });
    const json = exportSavedQueriesToJson();
    localStorage.clear();

    importSavedQueriesFromJson(json);
    importSavedQueriesFromJson(json);

    const queries = listSavedQueries();
    expect(queries).toHaveLength(2);
    expect(queries[0].id).not.toBe(queries[1].id);
  });

  it("migrates a legacy (pre-versioning) export file on import", () => {
    const legacyExport = JSON.stringify({
      version: 1,
      exportedAt: "2025-01-01T00:00:00.000Z",
      folders: [{ id: "f1", name: "Old Folder" }], // no parentId, no createdAt
      queries: [{ id: "q1", name: "Old Query", league: "Standard", steps: [] }], // no status/buyoutPrice/etc, no v
    });

    const result = importSavedQueriesFromJson(legacyExport);
    expect(result).toEqual({ foldersImported: 1, queriesImported: 1 });
    const imported = listSavedQueries()[0];
    expect(imported.status).toBe("securable");
    expect(imported.buyoutPrice).toEqual({ currency: "" });
    expect(imported.includeUniqueMods).toBe(false);
  });

  it("rejects a file exported by a newer app version", () => {
    const fromTheFuture = JSON.stringify({ version: 999, folders: [], queries: [{ id: "q1", name: "x", league: "Standard", steps: [] }] });
    expect(() => importSavedQueriesFromJson(fromTheFuture)).toThrow(/newer version/);
  });

  it("rejects a file with no recognizable queries or folders", () => {
    expect(() => importSavedQueriesFromJson(JSON.stringify({ version: 1, folders: [], queries: [] }))).toThrow();
  });

  it("rejects non-JSON input", () => {
    expect(() => importSavedQueriesFromJson("not json at all")).toThrow();
  });
});

describe("legacy localStorage data (pre-versioning)", () => {
  it("reads a bare array with missing fields without crashing, applying sensible defaults", () => {
    localStorage.setItem(
      "poe2-better-trade:saved-queries",
      JSON.stringify([{ id: "legacy-1", name: "Ancient", league: "Standard", steps: [] }]),
    );
    localStorage.setItem("poe2-better-trade:saved-query-folders", JSON.stringify([{ id: "f1", name: "Old" }]));

    const queries = listSavedQueries();
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({
      status: "securable",
      buyoutPrice: { currency: "" },
      includeUniqueMods: false,
      folderId: null,
    });

    const folders = listFolders();
    expect(folders[0].parentId).toBeNull();
  });

  it("drops entries that don't even look like a valid record, instead of crashing", () => {
    localStorage.setItem("poe2-better-trade:saved-queries", JSON.stringify([{ notAQuery: true }, null, 42]));
    expect(listSavedQueries()).toEqual([]);
  });
});

describe("regex store", () => {
  const REGEX_SNAPSHOT: RegexSnapshot = {
    enforceAffixCap: true,
    includeUniqueMods: false,
    steps: [{ kind: "category", categoryId: "armour.helmet" }],
  };

  it("keeps saved regexes and their folders apart from saved trade queries", () => {
    regexQueryStore.save({ ...REGEX_SNAPSHOT, name: "Regex" });
    regexQueryStore.createFolder("Regex folder");
    saveQuery({ ...BASE_SNAPSHOT, name: "Trade" });

    expect(regexQueryStore.list().map((q) => q.name)).toEqual(["Regex"]);
    expect(listSavedQueries().map((q) => q.name)).toEqual(["Trade"]);
    expect(regexQueryStore.listFolders().map((f) => f.name)).toEqual(["Regex folder"]);
    expect(listFolders()).toEqual([]);
  });

  it("stores only the regex snapshot's own fields, version-stamped", () => {
    regexQueryStore.save({ ...REGEX_SNAPSHOT, name: "Lean", league: "Standard" } as never);
    const raw = JSON.parse(localStorage.getItem("poe2-better-trade:saved-regexes")!);
    expect(raw.data[0].v).toBe(1);
    expect(raw.data[0]).not.toHaveProperty("league");
  });

  it("round-trips through its own export file", () => {
    const folder = regexQueryStore.createFolder("Helmets");
    regexQueryStore.save({ ...REGEX_SNAPSHOT, name: "Exported regex", folderId: folder.id });

    const json = regexQueryStore.exportToJson();
    localStorage.clear();

    expect(regexQueryStore.importFromJson(json)).toEqual({ foldersImported: 1, queriesImported: 1 });
    expect(regexQueryStore.list()[0]).toMatchObject({ name: "Exported regex", steps: REGEX_SNAPSHOT.steps });
    expect(listSavedQueries()).toEqual([]);
  });

  it("refuses the other tab's export file, pointing at the right tab", () => {
    saveQuery({ ...BASE_SNAPSHOT, name: "Trade" });
    regexQueryStore.save({ ...REGEX_SNAPSHOT, name: "Regex" });
    const tradeJson = exportSavedQueriesToJson();
    const regexJson = regexQueryStore.exportToJson();

    expect(() => regexQueryStore.importFromJson(tradeJson)).toThrow(/Trade tab/);
    expect(() => importSavedQueriesFromJson(regexJson)).toThrow(/Regex generator tab/);
  });

  it("treats an export file from before regexes existed (no kind) as a trade file", () => {
    const legacyExport = JSON.stringify({
      version: 1,
      folders: [],
      queries: [{ id: "q1", name: "Old Query", league: "Standard", steps: [] }],
    });
    expect(() => regexQueryStore.importFromJson(legacyExport)).toThrow(/Trade tab/);
    expect(importSavedQueriesFromJson(legacyExport)).toEqual({ foldersImported: 0, queriesImported: 1 });
  });
});

describe("after a game data update (a new league)", () => {
  const data = filtersJson as FiltersData;
  /** A stat id the previous league's data had and the current one doesn't ("#% increased chance to inflict Bleeding"). */
  const REMOVED_STAT = "explicit.stat_242637938";
  const PREVIOUS_LEAGUES = ["Forbidden Rites", "HC Forbidden Rites", "Runes of Aldur", "HC Runes of Aldur"];

  /** Writes entries the way the previous app version stored them: same container, same record shape. */
  function storedByPreviousVersion(key: string, entries: object[]) {
    localStorage.setItem(key, JSON.stringify({ v: 1, data: entries }));
  }

  const previousTradeEntry = {
    ...BASE_SNAPSHOT,
    league: "Runes of Aldur",
    steps: [
      { kind: "category", categoryId: "armour.gloves" },
      { kind: "stat", statId: REMOVED_STAT, min: 20 },
    ],
    v: 1,
    id: "old-1",
    name: "Saved last league",
    savedAt: "2026-10-04T20:15:00.000Z",
    folderId: null,
  };

  it("stamps what it saves with the leagues the current data is for", () => {
    const saved = saveQuery({ ...BASE_SNAPSHOT, name: "This league" });
    expect(saved.dataLeagues).toEqual(currentDataLeagues(data));
    expect(saved.dataLeagues).toContain(data.leagues[0].id);
    expect(regexQueryStore.save({ enforceAffixCap: true, includeUniqueMods: false, steps: [], name: "R" }).dataLeagues).toEqual(
      currentDataLeagues(data),
    );
    expect(checkSavedEntry(listSavedQueries()[0], data).previousLeague).toBe(false);
  });

  it("keeps a previous league's entries listed and intact, ids the data dropped included, and marks them", () => {
    storedByPreviousVersion("poe2-better-trade:saved-queries", [previousTradeEntry]);
    const [entry] = listSavedQueries();
    expect(entry).toMatchObject({ name: "Saved last league", league: "Runes of Aldur", steps: previousTradeEntry.steps });
    expect(entry.dataLeagues).toBeUndefined();
    expect(checkSavedEntry(entry, data).previousLeague).toBe(true);
  });

  it("marks entries stamped with leagues that have all ended", () => {
    storedByPreviousVersion("poe2-better-trade:saved-queries", [{ ...previousTradeEntry, dataLeagues: PREVIOUS_LEAGUES }]);
    const [entry] = listSavedQueries();
    expect(entry.dataLeagues).toEqual(PREVIOUS_LEAGUES);
    expect(checkSavedEntry(entry, data).previousLeague).toBe(true);
  });

  it("renaming, moving or deleting around a previous league's entry never restamps it as current", () => {
    storedByPreviousVersion("poe2-better-trade:saved-queries", [previousTradeEntry]);
    const folder = createFolder("Old stuff");
    renameSavedQuery("old-1", "Renamed");
    moveQueryToFolder("old-1", folder.id);
    saveQuery({ ...BASE_SNAPSHOT, name: "New" });
    const old = listSavedQueries().find((q) => q.id === "old-1")!;
    expect(old).toMatchObject({ name: "Renamed", folderId: folder.id, steps: previousTradeEntry.steps });
    expect(checkSavedEntry(old, data).previousLeague).toBe(true);
    const fresh = listSavedQueries().find((q) => q.name === "New")!;
    expect(checkSavedEntry(fresh, data).previousLeague).toBe(false);
  });

  it("previous league's regexes are kept and marked the same way", () => {
    storedByPreviousVersion("poe2-better-trade:saved-regexes", [
      { enforceAffixCap: true, includeUniqueMods: false, steps: [{ kind: "stat", statId: REMOVED_STAT }], v: 1, id: "r1", name: "Old regex", savedAt: "2026-10-04T20:20:00.000Z", folderId: null },
    ]);
    const [entry] = regexQueryStore.list();
    expect(entry.steps).toEqual([{ kind: "stat", statId: REMOVED_STAT }]);
    expect(checkSavedEntry(entry, data)).toEqual({
      previousLeague: true,
      changes: ["1 modifier no longer exists and is left out"],
    });
  });

  it("export then import keeps each entry's stamp, so a current entry stays current and an old one old", () => {
    storedByPreviousVersion("poe2-better-trade:saved-queries", [previousTradeEntry]);
    saveQuery({ ...BASE_SNAPSHOT, name: "This league" });
    const json = exportSavedQueriesToJson();
    localStorage.clear();

    importSavedQueriesFromJson(json);
    const byName = new Map(listSavedQueries().map((q) => [q.name, q]));
    expect(checkSavedEntry(byName.get("Saved last league")!, data).previousLeague).toBe(true);
    expect(checkSavedEntry(byName.get("This league")!, data).previousLeague).toBe(false);
    expect(byName.get("This league")!.dataLeagues).toEqual(currentDataLeagues(data));
  });

  it("a malformed stamp is dropped, keeping the entry (as from an older league)", () => {
    storedByPreviousVersion("poe2-better-trade:saved-queries", [{ ...previousTradeEntry, dataLeagues: "Runes of Aldur" }]);
    const [entry] = listSavedQueries();
    expect(entry.name).toBe("Saved last league");
    expect(entry).not.toHaveProperty("dataLeagues");
    expect(checkSavedEntry(entry, data).previousLeague).toBe(true);
  });
});
