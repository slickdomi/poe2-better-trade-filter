# PoE2 Better Trade Filter

A companion filter builder for the [Path of Exile 2 trade site](https://pathofexile2.com/trade). The official site lets you attach any modifier filter to any item category (e.g. a boots-only modifier to a sceptre search); this tool walks you through a locked-down pipeline — pick a category, then only modifiers that can actually roll on that category are selectable — with full undo, and a button that opens the equivalent search directly on the official trade site.

## How it works

- `packages/data-pipeline` fetches the official trade API's public `data/stats` / `data/items` / `data/filters` / `data/leagues` endpoints (no API key needed), poe2db.tw's per-item-type "Modifiers Calc" data, and the [RePoE-fork](https://repoe-fork.github.io/poe2/) PoE2 data export (community-maintained, mined from game files), then cross-references them into a single `packages/web/src/data/filters.json` describing, per item category, which trade stat ids are eligible. poe2db.tw is the main source of which modifiers roll where; RePoE-fork fills in base items, implicits, unique mods and the few item types poe2db doesn't cover (see below).
- `packages/web` is a static React + TypeScript SPA that reads that file and builds the search step by step.
- The "open in official trade site" button builds the query and gzip/base64url-encodes it directly into a `pathofexile2.com/trade/search/poe2/{league}/{blob}` URL — the same mechanism the official site's own "search for similar items" link uses. (The site moved there from `pathofexile.com/trade2` with the Conquerors of Wraeclast release; the data API the pipeline reads, `pathofexile.com/api/trade2/data/*`, did not move.) No backend or server-side proxy is involved.
- The **Regex generator** tab reuses the same category → modifier pipeline to build an in-game search string (stash/vendor search box) instead of a trade link (`packages/web/src/lib/regex.ts`). Each modifier is matched by the shortest slice of its text no other eligible modifier contains, to stay under the 250-character limit. Saved regexes are their own pool, separate from saved trade queries, with their own export/import files.
- **Saved data across league updates** (`packages/web/src/lib/previousLeague.ts`): each saved query and regex records the leagues the game data was for when it was saved. After a data update for a new league, older entries are marked "Previous league", and so is anything saved before this was recorded.
  - They still load. Modifiers, base types, item types and item properties the new data no longer has are left out, and an ended league switches to the current one (Hardcore to Hardcore).
  - The saved entry itself is never rewritten.
  - Shared links from an older league load the same way.
  - `src/lib/fixtures/` holds saved data exported with the Forbidden Rites / Runes of Aldur data. Tests check that it still imports, loads and builds a search against whatever data ships. When a league's data is replaced, add an export from the outgoing league there.

## Data sources & attribution

Game data ultimately belongs to Grinding Gear Games. This project only reads already-public data (GGG's own trade API, poe2db.tw's public item pages, and RePoE-fork's published JSON export) — it does not extract anything from the game client itself.

## Running everything via Docker

Per project policy, nothing is installed or run on the host directly — everything goes through Docker.

```sh
# Refresh packages/web/src/data/filters.json from live sources (manual, on demand):
docker compose run --rm data-pipeline

# Start the dev server (http://localhost:5173):
docker compose up web
```

Optionally set `CONTACT_EMAIL=you@example.com` (passed as `-e CONTACT_EMAIL` to the `data-pipeline` run above) to have it sent in the trade API's `User-Agent` header, per GGG's developer policy of identifying API clients.

### Where modifier data comes from

**poe2db.tw** is the main source for which modifiers can roll on which item type. RePoE-fork is a volunteer export that can lag a league launch by weeks: at the Conquerors of Wraeclast launch it was missing 87 bases the trade site already listed, and its mod data predated the patch. poe2db tracks patches closely and lists each item type's mod pool directly.

poe2db.tw has no formal API. Instead, `packages/data-pipeline/src/poe2dbScrape.ts` reads the `new ModsView({...})` JSON object that each "Modifiers Calc" page renders (see `src/poe2db/extractModsView.ts`) and saves it to `raw-cache/poe2db/*.json`. It runs as part of `npm run fetch` and makes one request every half-second, 58 pages in all, about a minute.

- The page list is `src/poe2db/modPages.ts`. Armour is split per attribute combination (`Helmets_str`, `Helmets_str_int`, …), and jewels are split per base.
- Each page also lists its base types. These are added to RePoE's, so the base-type picker has a new league's bases even before RePoE does.
- If any page fails to load or has changed shape, the scraper names it and exits non-zero. A refresh then stops before `parse.ts` instead of quietly publishing a thinner `filters.json`.

poe2db shows mods as display text ("+(80—89) to maximum Life"), not trade stat ids. `src/poe2db/resolvePoe2dbText.ts` turns each line back into trade wording and looks it up among the trade API's explicit and implicit stats. It handles ranges → `#`, singular/plural and `reduced`↔`increased`. A weapon's or armour piece's own defences, accuracy and attack speed resolve to the "(Local)" twin. Lines with no trade equivalent go to `raw-cache/poe2db-unmatched.txt`, with counts. Most of them are essence "choose one" text, enchant-only lines, and content the trade site doesn't index.

Pools and tiers:

- **Pools used:** normal prefixes/suffixes, Corrupted, Desecrated, and Essence/Perfect Essence.
- **Currency pools:** a currency adds these as ordinary prefixes and suffixes. Each gets its own tier ladder, labelled with poe2db's title for it:
  - one Conqueror pool per slot: Thrud's Might (weapons), Vorana's Carnage (helmets), Medved's Tending (body armour), Kolr's Hunt and Katla's Gloom (gloves), Uhtred's Sidereus (boots);
  - Liquid Emotions (jewels);
  - Rotmother's Ducat (empty so far).
- **Verisium Alloys:** poe2db lists them in its "Perfect Essence / Alloy" pool. Each swaps a random mod on a rare item for its own guaranteed one. Their mods are kept and their tier ladders are labelled with the alloy's name. Some stats reach an item type only through an alloy; in the picker those carry the alloy's name as a tag, for example "+# to all Attributes" on a dagger (Transcendent Alloy) or "+# to Spirit" on boots (Mystic Alloy). The tag shows only while every item type still possible needs the alloy for that stat. The Fractured variant carries the same tag. No Desecrated variant is offered where only an alloy brings the stat.
- **Pools left out:** runes and soul cores (`socketable`/`bonded`), and Orb of Sacrifice upgrades. Those upgrades still reach the unique-only list through RePoE.
- **Tiers:** a mod's tier rows become the tier ladder when it has a single stat with a single value.
- **Prefix or suffix** is worked out per category, because the game puts the same stat in different slots on different item types. For example, "+# to Level of all Minion Skills" is a suffix on helmets and a prefix on sceptres. Plain single-stat mods decide; a hybrid's lines and essence-only mods count only where there is no plain mod.

**RePoE-fork** still provides:

- base items, the item-name lists and the requirement/defence filters per category;
- implicits and unique-only mods;
- the full mod data for the item types poe2db has no usable page for:
  - **Shields** (Tower Shields, Crest Shields, Targes): poe2db has no modifier data for them.
  - **Waystones:** every waystone mod is a multi-line bundle that matches no trade stat.
  - **Precursor Tablets:** many mods show raw internal stat names.

Those three categories keep whatever RePoE last exported, so right after a league launch they can be out of date until RePoE catches up.

**Genesis Tree / Otherworldly** mods are rings, belts and amulets that drop pre-rolled with mods normally restricted to other slots. They come only from poe2db's `breach_minion`/`breach_caster`/`breach_otherworldly` pools (`src/poe2db/loadPoe2dbEligibility.ts`). RePoE's tag for them turned out unreliable when checked directly. For example, the "of the Taskmaster" mod (`+1 to Level of all Minion Skills`) is tagged `ring` in RePoE, but poe2db only ever shows it on the **Belt** page. The tags were swapped like this across nearly the whole mod family.

## Deploying (GitHub Pages)

`.github/workflows/deploy.yml` builds `packages/web` (against the `filters.json` already committed to the repo — it does not re-run the data pipeline) and publishes it to GitHub Pages on every push to `main`.

One-time setup: in the repo's **Settings → Pages**, set **Source** to **GitHub Actions**. The workflow uses `actions/configure-pages` to compute the right Vite `--base` automatically — `/` when a custom domain is attached (Pages serves it from the domain root), or `/<repo-name>/` for the default `https://<owner>.github.io/<repo-name>/` URL. No manual flag to update either way, including if a custom domain is added or removed later.

## Known v1 limitations

- Only equipment categories that roll ordinary prefix/suffix modifiers are covered (see `packages/data-pipeline/src/categoryItemClasses.ts`) — gems, currency, relics, map fragments, etc. aren't mapped yet. Claws and Flails are left out until they're in the game.
- Mods that grant more than one stat at once:
  - In poe2db-sourced categories, each stat becomes eligible, but there's no tier ladder for it (the same applies to two-value stats like "Adds # to # Fire Damage").
  - In the RePoE-only categories (shields, waystones, tablets), they're skipped during the RePoE↔trade stat-id join (logged as "multi-stat mods skipped") rather than guessed at.
- The prefix/suffix badge is left off, and the stat doesn't count toward the 3-prefix/3-suffix cap, where the slot isn't settled. That's either because the item type rolls the stat both ways (Rarity is both a prefix and a suffix on rings), or because no category is chosen yet and the possible ones disagree.
- For shields, waystones and tablets, base names come from RePoE-fork alone, so bases added in a new league are missing from the base-type picker until RePoE catches up.
- Dependencies respect a 14-day install cooldown (see `.npmrc`, https://cooldowns.dev/) as a supply-chain safety measure.
