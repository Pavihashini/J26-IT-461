// Works out how much of each planner ingredient the inventory can still supply on the planned day.
// It only reads the inventory items it is given. Nothing here changes any stock.

const normal = (text) => String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

// The name on screen: "Red dhal / parippu" -> "Red dhal", "Fish (mixed, planning proxy)" -> "Fish".
export const friendlyName = (name) => String(name).split(' / ')[0].replace(/\s*\([^)]*\)/g, '').trim() || String(name);

// Inventory name = planner name. Only these are accepted besides an identical name; nothing else is guessed.
const ALIASES = new Map([
  ['chicken breast', 'chicken'],
  ['tomatoes', 'tomato'],
  ['carrots', 'carrot'],
  ['eggs', 'egg'],
  ['onions', 'big onion'],
]);

// How many planner units one inventory unit is. A missing entry means the units cannot be converted.
const UNIT_FACTORS = {
  kg: new Map([['kg', 1], ['g', 0.001]]),
  litre: new Map([['l', 1], ['litre', 1], ['litres', 1], ['ml', 0.001]]),
  piece: new Map([['unit', 1], ['units', 1], ['piece', 1], ['pieces', 1]]),
  loaf_450g: new Map([['unit', 1], ['units', 1], ['loaf', 1], ['loaves', 1]]),
};
const factorFor = (from, to) => UNIT_FACTORS[to]?.get(normal(from));

const wholeUnits = (unit) => unit === 'piece' || unit === 'loaf_450g';
// Round down, never up: 3 decimals for kg and litre, whole numbers for pieces and loaves.
const roundDown = (value, unit) => (wholeUnits(unit) ? Math.floor(value + 1e-9) : Math.floor(value * 1000 + 1e-9) / 1000);
const roundNear = (value, unit) => (wholeUnits(unit) ? Math.round(value) : Math.round(value * 1000) / 1000);

/**
 * @param ingredients planner ingredients: [{ name, unit }]
 * @param items       inventory items (overview.items), each with name, unit and batches
 * @param date        planned date, YYYY-MM-DD
 * @returns { amounts, unmatched, matchedCount }
 *   amounts:   by planner ingredient name { amount, expired, early, unit, items }, only for ingredients that matched.
 *              amount is the usable stock (rounded down); expired and early are the amounts left out, because they are
 *              expired already or expire before the planned date.
 *   unmatched: inventory items that matched no planner ingredient, or could not be converted to its unit.
 */
export function plannerStock(ingredients, items, date) {
  const byName = new Map();
  ingredients.forEach((ingredient) => {
    [normal(ingredient.name), normal(friendlyName(ingredient.name))].forEach((key) => { if (!byName.has(key)) byName.set(key, ingredient); });
  });

  const totals = new Map();
  const unmatched = [];
  (items || []).forEach((item) => {
    const key = normal(item.name);
    const target = byName.get(key) ?? (ALIASES.has(key) ? byName.get(ALIASES.get(key)) : undefined);
    const factor = target ? factorFor(item.unit, target.unit) : undefined;
    if (!target || factor === undefined) { unmatched.push(item); return; }
    if (!totals.has(target.name)) totals.set(target.name, { unit: target.unit, usable: 0, expired: 0, early: 0, items: [] });
    const row = totals.get(target.name);
    row.items.push(item.name);
    (item.batches || []).forEach((batch) => {
      const quantity = Number(batch.quantity_remaining) * factor;
      if (!(quantity > 0)) return;
      if (batch.expired) row.expired += quantity;
      else if (date && batch.expiry_date < date) row.early += quantity;
      else row.usable += quantity;
    });
  });

  const amounts = {};
  totals.forEach((row, name) => {
    amounts[name] = { amount: roundDown(row.usable, row.unit), expired: roundNear(row.expired, row.unit), early: roundNear(row.early, row.unit), unit: row.unit, items: row.items };
  });
  return { amounts, unmatched, matchedCount: totals.size };
}
