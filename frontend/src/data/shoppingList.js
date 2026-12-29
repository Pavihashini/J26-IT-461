// The shopping list: one set of rows (order, rounding and total) for the screen, the printed page and the CSV file.
import { friendlyName, purchaseCosts } from './plannerStock.js';

export const quantity = (value) => Number(value).toLocaleString('en-LK', { maximumFractionDigits: 2 });
export const isPiece = (unit) => unit === 'piece' || unit === 'pieces';
export const fieldUnit = (unit) => (isPiece(unit) ? 'pcs' : unit === 'loaf_450g' ? 'loaf' : unit === 'litre' ? 'L' : unit);
export const unitWord = (unit, amount) => (unit === 'loaf_450g' ? (Number(amount) === 1 ? 'loaf' : 'loaves') : fieldUnit(unit));
export const wholeAmount = (amount) => Number(amount).toLocaleString('en-LK', { maximumFractionDigits: 0 });
export const rupees = (amount) => `Rs. ${wholeAmount(amount)}`;
// From Rs. 100 up the price per unit has no decimals, below that two decimals.
export const unitPrice = (price) => `Rs. ${Number(price).toLocaleString('en-LK', Number(price) >= 100 ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const perUnit = (unit) => (unit === 'loaf_450g' ? 'loaf' : isPiece(unit) ? 'piece' : unit);
export const priceSource = { own: 'your last price', published: 'guide price', estimate: 'estimated price' };
export const unpricedText = (count) => (count === 1 ? '1 item has no price and is not in this total.' : `${count} items have no price and are not in this total.`);

const round2 = (value) => Math.round(Number(value) * 100) / 100;
const dateOf = (iso, options) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', options);
export const longDate = (iso) => dateOf(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(',', '');

// Said on the buying list.
export const bufferLine = (percent) => (percent > 0 ? `Includes a ${percent}% safety buffer.` : 'No safety buffer.');

// What the saved plan used, for example "100 customers, sunny, normal day, 10% safety buffer".
export function planSummary(result) {
  const people = Number(result.customers).toLocaleString('en-LK');
  return [`${people} ${Number(result.customers) === 1 ? 'customer' : 'customers'}`, result.weather && result.weather.toLowerCase(), result.holiday ? 'holiday or festival' : 'normal day', result.buffer > 0 ? `${result.buffer}% safety buffer` : 'no safety buffer'].filter(Boolean).join(', ');
}

/**
 * Turns the saved plan into the rows of the shopping list. It always has ALL items, whatever the page shows.
 * Each row: { ingredient, name, amount, unit, unitText, inStock, price, source, cost } (price, source and cost are null without a price).
 * The total is the sum of the rounded row costs, so the rows always add up. Items without a price are left out of it.
 */
export function shoppingList(result) {
  const purchases = result.purchases.map((item) => ({ ...item, to_purchase: round2(item.to_purchase) }));
  const money = purchaseCosts(purchases, result.prices || {});
  const rows = purchases
    .map((item) => {
      const priced = money.costs[item.ingredient];
      return {
        ingredient: item.ingredient,
        name: friendlyName(item.ingredient),
        amount: item.to_purchase,
        unit: item.unit,
        unitText: unitWord(item.unit, item.to_purchase),
        inStock: item.in_stock,
        price: priced ? priced.price : null,
        source: priced ? priced.source : null,
        cost: priced ? priced.cost : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    rows,
    total: money.total,
    own: money.own,
    guide: money.guide,
    unpriced: money.unpriced,
    priced: rows.length - money.unpriced,
    restaurant: result.restaurant,
    date: result.date,
    summary: planSummary(result),
    bufferLine: bufferLine(result.buffer),
  };
}

/* ------------------------------------------------------------------ CSV */
// One CSV value. Text that starts with = + - @ gets a ' in front so Excel does not run it as a formula.
// Values with a comma, a quote or a new line are quoted, and quotes inside are doubled.
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const csvFileName = (list) => `shopping-list-${list.date}.csv`;

// The CSV text, without the BOM (csvBlob adds it). Numbers are plain: no "Rs." and no thousands commas.
export function shoppingCsv(list) {
  const lines = [['Item', 'Buy', 'Unit', 'Price per unit (LKR)', 'Price source', 'Cost (LKR)']];
  list.rows.forEach((row) => {
    lines.push([row.name, row.amount, row.unitText, row.price === null ? '' : round2(row.price), row.source ? priceSource[row.source] : 'no price', row.cost === null ? '' : row.cost]);
  });
  lines.push(['Total', '', '', '', '', list.priced > 0 ? list.total : '']);
  return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// UTF-8 with a BOM so Excel shows the text correctly.
export const csvBlob = (text) => new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' });
