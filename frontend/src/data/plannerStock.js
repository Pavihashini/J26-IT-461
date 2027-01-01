// Works out how much of each planner ingredient the inventory can still supply on the planned day,
// and which of that stock expires soon. It only reads the inventory items it is given. Nothing here changes any stock.

const normal = (text) => String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

// The name on screen: "Red dhal / parippu" -> "Red dhal", "Fish (mixed, planning proxy)" -> "Fish".
export const friendlyName = (name) => String(name).split(' / ')[0].replace(/\s*\([^)]*\)/g, '').trim() || String(name);

// Stock that expires on the planned day or up to this many days after it counts as "expiring soon".
export const EXPIRING_SOON_DAYS = 3;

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

const addDays = (iso, days) => {
  const day = new Date(`${iso}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
};

// Finds the planner ingredient of an inventory item, and how many planner units one of its units is.
function matcher(ingredients) {
  const byName = new Map();
  ingredients.forEach((ingredient) => {
    [normal(ingredient.name), normal(friendlyName(ingredient.name))].forEach((key) => { if (!byName.has(key)) byName.set(key, ingredient); });
  });
  return (item) => {
    const key = normal(item.name);
    const target = byName.get(key) ?? (ALIASES.has(key) ? byName.get(ALIASES.get(key)) : undefined);
    return { target, factor: target ? factorFor(item.unit, target.unit) : undefined };
  };
}

// Name matching, unit conversion and batch reading, shared by the usable stock and the prices below.
// Every batch is turned into planner units, with its own cost per planner unit.
function collect(ingredients, items) {
  const find = matcher(ingredients);
  const rows = new Map();
  const unmatched = [];
  (items || []).forEach((item) => {
    const { target, factor } = find(item);
    if (!target || factor === undefined) { unmatched.push(item); return; }
    if (!rows.has(target.name)) rows.set(target.name, { unit: target.unit, items: [], batches: [] });
    const row = rows.get(target.name);
    row.items.push(item.name);
    (item.batches || []).forEach((batch) => {
      const cost = Number(batch.purchase_cost_per_unit) / factor;
      // Batches that are used up stay in the list (quantity 0): their price still tells the last purchase price.
      row.batches.push({ quantity: Math.max(0, Number(batch.quantity_remaining) * factor) || 0, expired: Boolean(batch.expired), expiry: batch.expiry_date, received: batch.received_date, id: Number(batch.id) || 0, cost: Number.isFinite(cost) ? Math.round(cost * 1e6) / 1e6 : 0 });
    });
  });
  return { rows, unmatched };
}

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
  const { rows, unmatched } = collect(ingredients, items);
  const amounts = {};
  rows.forEach((row, name) => {
    let usable = 0;
    let expired = 0;
    let early = 0;
    row.batches.filter((batch) => batch.quantity > 0).forEach((batch) => {
      if (batch.expired) expired += batch.quantity;
      else if (date && batch.expiry < date) early += batch.quantity;
      else usable += batch.quantity;
    });
    amounts[name] = { amount: roundDown(usable, row.unit), expired: roundNear(expired, row.unit), early: roundNear(early, row.unit), unit: row.unit, items: row.items };
  });
  return { amounts, unmatched, matchedCount: rows.size };
}

const SUGGESTION_PORTIONS = 10; // "Buy to add these" covers this many portions
const screenUnit = (unit) => (unit === 'unit' ? 'piece' : unit);
// What is missing, rounded up so it is always enough: whole numbers for pieces, 2 decimals for the rest.
const shortfall = (needed, have, unit) => {
  const missing = needed - have;
  if (missing <= 1e-9) return 0;
  return unit === 'unit' ? Math.ceil(missing - 1e-9) : Math.ceil(missing * 100 - 1e-6) / 100;
};

/**
 * What the restaurant's own dishes (the ones on the Cook a dish tab) can be cooked with on the planned day.
 * Every inventory item counts, by its id, so no name has to match. Expired stock and stock that expires before the day do not count.
 * @param dishes      [{ name, needs: [{ id, name, unit, active, perPortion }] }], perPortion in the item's own unit
 * @param items       inventory items (overview.items)
 * @param date        planned date, YYYY-MM-DD
 * @param ingredients planner ingredients, used only to find the items behind an amount the user typed
 * @param typed       amounts the user typed, by planner ingredient name. They replace the stock of the matching items:
 *                    the stock that expires first is assumed to be used first, and anything above the stock has no known date.
 * @returns { dishes, expiring }
 *   dishes:   [{ dish, max_portions, to_buy: [{ ingredient, quantity, unit }], uses: [{ ingredient, quantity_per_portion }] }]
 *   expiring: stock that expires from the planned day up to EXPIRING_SOON_DAYS later, by inventory name
 *             { unit, soonest, amount, cost, lots: [{ expiry, amount, cost }] }, with each batch's own purchase cost.
 */
export function ownDishPlan(dishes, items, date, ingredients = [], typed = {}) {
  const last = addDays(date, EXPIRING_SOON_DAYS);
  const stock = new Map();
  (items || []).forEach((item) => {
    const lots = (item.batches || [])
      .filter((batch) => Number(batch.quantity_remaining) > 0 && !batch.expired && (!batch.expiry_date || batch.expiry_date >= date))
      .map((batch) => ({ expiry: batch.expiry_date || '', amount: Number(batch.quantity_remaining), price: Number(batch.purchase_cost_per_unit) || 0 }))
      .sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'));
    stock.set(item.id, { name: item.name, unit: item.unit, lots });
  });

  const find = matcher(ingredients);
  Object.entries(typed).forEach(([name, value]) => {
    const matches = (items || []).map((item) => ({ item, ...find(item) })).filter((match) => match.target?.name === name && match.factor !== undefined);
    if (matches.length === 0) return;
    let left = Math.max(0, Number(value) || 0); // in the planner's unit
    const lots = matches.flatMap(({ item, factor }) => stock.get(item.id).lots.map((lot) => ({ lot, factor })));
    lots.sort((a, b) => (a.lot.expiry || '9999').localeCompare(b.lot.expiry || '9999'));
    lots.forEach(({ lot, factor }) => {
      const take = Math.min(lot.amount * factor, left);
      left -= take;
      lot.amount = take / factor;
    });
    if (left > 1e-9) stock.get(matches[0].item.id).lots.push({ expiry: '', amount: left / matches[0].factor, price: 0 });
  });

  const expiring = {};
  stock.forEach((entry) => {
    entry.usable = entry.lots.reduce((sum, lot) => sum + lot.amount, 0);
    const lots = entry.lots.filter((lot) => lot.expiry && lot.expiry <= last && lot.amount > 1e-9).map((lot) => ({ expiry: lot.expiry, amount: lot.amount, cost: lot.amount * lot.price }));
    if (lots.length === 0) return;
    expiring[entry.name] = { unit: screenUnit(entry.unit), soonest: lots[0].expiry, amount: lots.reduce((sum, lot) => sum + lot.amount, 0), cost: lots.reduce((sum, lot) => sum + lot.cost, 0), lots };
  });

  const planned = dishes.map((dish) => {
    const needs = dish.needs.filter((need) => need.perPortion > 0);
    if (needs.length === 0) return null;
    const have = (need) => (need.active ? stock.get(need.id)?.usable ?? 0 : 0);
    return {
      dish: dish.name,
      max_portions: Math.min(...needs.map((need) => Math.floor(have(need) / need.perPortion + 1e-9))),
      to_buy: needs.map((need) => ({ ingredient: need.name, quantity: shortfall(need.perPortion * SUGGESTION_PORTIONS, have(need), need.unit), unit: screenUnit(need.unit) })).filter((item) => item.quantity > 0),
      uses: needs.map((need) => ({ ingredient: need.name, quantity_per_portion: need.perPortion })),
    };
  }).filter(Boolean);
  planned.sort((a, b) => b.max_portions - a.max_portions || a.to_buy.length - b.to_buy.length || a.dish.localeCompare(b.dish));
  return { dishes: planned, expiring };
}

// Cost of the first `amount` of the expiring stock, soonest lots first.
function costOf(lots, amount) {
  let left = amount;
  let cost = 0;
  lots.forEach((lot) => {
    const take = Math.min(lot.amount, left);
    if (take > 0) { cost += (take / lot.amount) * lot.cost; left -= take; }
  });
  return cost;
}

/**
 * Splits the dishes that can be cooked (max_portions > 0) into those that use expiring stock and the others.
 * first: [{ dish, soon: [{ ingredient, unit, expiry, amount, cost }], expiry, cost }] ordered by the soonest expiry,
 *        then the higher cost of the expiring stock the dish can use, then more portions, then the name.
 * rest:  the other dishes, most portions first.
 * "soon" lists the expiring ingredients of the dish, soonest first. The amount a dish can use is the smaller of
 * (max_portions x quantity_per_portion) and the amount expiring soon.
 */
export function dishesByExpiry(dishes, expiring) {
  const first = [];
  const rest = [];
  dishes.filter((dish) => dish.max_portions > 0).forEach((dish) => {
    const soon = (dish.uses || []).map((use) => {
      const info = expiring[use.ingredient];
      if (!info) return null;
      const amount = Math.min(dish.max_portions * use.quantity_per_portion, info.amount);
      return amount > 0 ? { ingredient: use.ingredient, unit: info.unit, expiry: info.soonest, amount, cost: costOf(info.lots, amount) } : null;
    }).filter(Boolean).sort((a, b) => a.expiry.localeCompare(b.expiry) || b.cost - a.cost);
    if (soon.length > 0) first.push({ dish, soon, expiry: soon[0].expiry, cost: soon.reduce((sum, entry) => sum + entry.cost, 0) });
    else rest.push(dish);
  });
  first.sort((a, b) => a.expiry.localeCompare(b.expiry) || b.cost - a.cost || b.dish.max_portions - a.dish.max_portions || a.dish.dish.localeCompare(b.dish.dish));
  rest.sort((a, b) => b.max_portions - a.max_portions);
  return { first, rest };
}

// Dishes that cannot be cooked yet: those that would use expiring stock come first, soonest first. The others keep their order.
export function blockedByExpiry(dishes, expiring) {
  const withSoon = [];
  const others = [];
  dishes.filter((dish) => dish.max_portions === 0).forEach((dish) => {
    const soon = (dish.uses || []).filter((use) => expiring[use.ingredient]).map((use) => ({ ingredient: use.ingredient, expiry: expiring[use.ingredient].soonest })).sort((a, b) => a.expiry.localeCompare(b.expiry));
    if (soon.length > 0) withSoon.push({ dish, soon });
    else others.push({ dish, soon });
  });
  withSoon.sort((a, b) => a.soon[0].expiry.localeCompare(b.soon[0].expiry));
  return [...withSoon, ...others];
}

// Expiring stock that no dish on the "can cook" list uses. Soonest first, then the higher cost.
export function unusedExpiring(dishes, expiring) {
  const used = new Set();
  dishes.filter((dish) => dish.max_portions > 0).forEach((dish) => (dish.uses || []).forEach((use) => used.add(use.ingredient)));
  return Object.entries(expiring)
    .filter(([name]) => !used.has(name))
    .map(([name, info]) => ({ ingredient: name, ...info }))
    .sort((a, b) => a.soonest.localeCompare(b.soonest) || b.cost - a.cost || a.ingredient.localeCompare(b.ingredient));
}

// A short text of what can be cooked, used to notice that the stock or the dishes changed after a plan was made.
export const cookDigest = (cook) => (cook ? JSON.stringify([
  cook.dishes.map((dish) => [dish.dish, dish.max_portions, dish.to_buy.map((item) => [item.ingredient, item.quantity])]),
  Object.keys(cook.expiring).sort().map((name) => [name, cook.expiring[name].soonest, Math.round(cook.expiring[name].amount * 1000) / 1000, Math.round(cook.expiring[name].cost * 100) / 100]),
]) : '');

/**
 * The price per planner unit for each planner ingredient, and where it comes from.
 *  1. Your own price: purchase_cost_per_unit of the newest delivery (latest received_date, then the highest id) of the
 *     matching inventory items, if it is above 0, converted to the planner unit.
 *  2. Otherwise the guide price, only if its unit is the planner's unit.
 *  3. Otherwise no price (the ingredient is left out of the result).
 * @param guide guide prices by planner ingredient name { price, unit, kind: 'published' | 'estimate' }
 * @returns by planner ingredient name { price, source: 'own' | 'published' | 'estimate' }
 */
export function purchasePrices(ingredients, items, guide) {
  const { rows } = collect(ingredients, items);
  const prices = {};
  ingredients.forEach((ingredient) => {
    const newest = (rows.get(ingredient.name)?.batches ?? [])
      .filter((batch) => batch.cost > 0)
      .sort((a, b) => String(b.received ?? '').localeCompare(String(a.received ?? '')) || b.id - a.id)[0];
    const listed = guide?.[ingredient.name];
    if (newest) prices[ingredient.name] = { price: newest.cost, source: 'own' };
    else if (listed && listed.unit === ingredient.unit && listed.price > 0) prices[ingredient.name] = { price: listed.price, source: listed.kind };
  });
  return prices;
}

/**
 * The cost of what to buy. Each item costs to_purchase x price, rounded to a whole rupee. The total is the sum of those
 * rounded costs for every item that has a price, so the rows always add up. An item without a price is never counted as 0.
 * @param purchases [{ ingredient, to_purchase }]
 * @returns { costs: { [ingredient]: { price, source, cost } }, total, own, guide, unpriced }
 *   own and guide are the parts of the total that come from your own prices and from guide prices (published or estimate).
 */
export function purchaseCosts(purchases, prices) {
  const costs = {};
  let own = 0;
  let guide = 0;
  let unpriced = 0;
  purchases.forEach((item) => {
    const found = prices[item.ingredient];
    if (!found) { unpriced += 1; return; }
    const cost = Math.round(Number(item.to_purchase) * found.price);
    costs[item.ingredient] = { ...found, cost };
    if (found.source === 'own') own += cost;
    else guide += cost;
  });
  return { costs, total: own + guide, own, guide, unpriced };
}
