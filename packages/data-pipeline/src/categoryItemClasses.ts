/**
 * Maps the official trade site's `type_filters.category` option ids
 * (pathofexile.com/api/trade2/data/filters) to RePoE `item_class` names
 * (repoe-fork.github.io/poe2/item_classes.json). There is no shared source
 * for this join — both sides were inspected by hand against a live data
 * pull and the mapping recorded here.
 *
 * v1 intentionally only covers equipment slots that roll normal
 * prefix/suffix modifiers (weapons, armour, accessories, jewels, flasks,
 * waystones, tablets). Categories left out (gems, cards, currency, relics,
 * map fragments, etc.) simply won't appear in the generated category picker
 * until someone extends this map.
 *
 * Precursor Tablets (RePoE item_class "TowerAugmentation" — its own display
 * name is "Tablet", confirmed in repoe-item-classes.json) roll ordinary
 * weighted prefix/suffix mods same as any other equipment, just tagged by
 * tablet type (tower_augment_abyss, _breach, _ritual, etc. — each its own
 * mods_by_base.json entry); their fixed per-type implicit is picked up the
 * same way any other base's `implicits` are. No poe2db data needed.
 *
 * Claw and Flail are omitted even though RePoE marks their bases
 * `release_state: "released"` and some Flail base names do appear in a live
 * trade-items.json pull — per direct confirmation (as of the Conquerors of
 * Wraeclast release) those weapon types aren't obtainable in the game yet.
 * Add them once they ship. Swords, Daggers and Traps (RePoE item_class
 * "TrapTool", two-handed per its tags) shipped with that release.
 *
 * FishingRod is omitted too — it's a real, tradeable item, just an easter
 * egg rather than something anyone filters trade for.
 */
export const CATEGORY_ITEM_CLASSES: Record<string, string[]> = {
  "weapon.dagger": ["Dagger"],
  "weapon.onesword": ["One Hand Sword"],
  "weapon.oneaxe": ["One Hand Axe"],
  "weapon.onemace": ["One Hand Mace"],
  "weapon.spear": ["Spear"],
  "weapon.onemelee": ["Dagger", "One Hand Sword", "One Hand Axe", "One Hand Mace", "Spear"],
  "weapon.twosword": ["Two Hand Sword"],
  "weapon.twoaxe": ["Two Hand Axe"],
  "weapon.twomace": ["Two Hand Mace"],
  "weapon.warstaff": ["Warstaff"],
  "weapon.twomelee": ["Two Hand Sword", "Two Hand Axe", "Two Hand Mace", "Warstaff"],
  "weapon.talisman": ["Talisman"],
  "weapon.bow": ["Bow"],
  "weapon.crossbow": ["Crossbow"],
  "weapon.ranged": ["Bow", "Crossbow"],
  "weapon.wand": ["Wand"],
  "weapon.sceptre": ["Sceptre"],
  "weapon.staff": ["Staff"],
  "weapon.caster": ["Wand", "Sceptre", "Staff"],
  "weapon.trap": ["TrapTool"],
  "weapon": [
    "Dagger", "One Hand Sword", "One Hand Axe", "One Hand Mace", "Spear",
    "Two Hand Sword", "Two Hand Axe", "Two Hand Mace", "Warstaff", "Talisman",
    "Bow", "Crossbow", "Wand", "Sceptre", "Staff", "TrapTool",
  ],
  "armour.helmet": ["Helmet"],
  "armour.chest": ["Body Armour"],
  "armour.gloves": ["Gloves"],
  "armour.boots": ["Boots"],
  "armour.quiver": ["Quiver"],
  "armour.shield": ["TowerShield", "CrestShield", "Targe"],
  "armour.focus": ["Focus"],
  "armour.buckler": ["Buckler"],
  "armour": ["Helmet", "Body Armour", "Gloves", "Boots", "Quiver", "TowerShield", "CrestShield", "Targe", "Focus", "Buckler"],
  "accessory.amulet": ["Amulet"],
  "accessory.belt": ["Belt"],
  "accessory.ring": ["Ring"],
  "accessory": ["Amulet", "Belt", "Ring"],
  "jewel": ["Jewel", "AbyssJewel"],
  "flask.life": ["LifeFlask"],
  "flask.mana": ["ManaFlask"],
  "flask.charm": ["UtilityFlask"],
  "flask": ["LifeFlask", "ManaFlask", "UtilityFlask"],
  "map.waystone": ["Map"],
  "map.tablet": ["TowerAugmentation"],
};
