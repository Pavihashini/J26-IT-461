import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Cloud, CloudRain, Info, Loader2, LogOut, Minus, Plus, Star, Sun } from 'lucide-react';
import { initialDishes, ingredientCatalog, isoDaysFromNow, todayISO } from '../data/mockData.js';
import { menuCategories } from '../data/restaurantMenu.js';
import { fetchCustomerSuggestion, fetchDishForecast, fetchForecastOptions } from '../services/api.js';
import IngredientForecastPanel from '../components/IngredientForecastPanel.jsx';
import Dialog from '../components/FcDialog.jsx';
import { DateNote, HolidayNote, WeatherNote } from '../components/AutoNotes.jsx';
import { useHoliday, useWeather } from '../hooks/useAutoDay.js';
import { Plate } from './HomePage.jsx';
import { holidayName } from '../data/holidays.js';
import './DemandForecastPage.css';

const ingredientById = Object.fromEntries(ingredientCatalog.map((item) => [item.id, item]));
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ASK_DELAY = 300;
const FIRST_DISHES = 12;
const STRIP_DAYS = 7;
const TABS = [
  { id: 'plan', label: 'Dish plan' },
  { id: 'ingredients', label: 'Ingredients needed' },
  { id: 'daily', label: 'Daily use forecast' },
];
const NOTICE = 'Menu group sales are predicted by a Poisson Regression model trained on estimated daily sales. The split into single dishes, the biryani numbers and the recipe amounts are sample assumptions. Ingredient amounts are calculated from the average use per customer and the expected customers, which a Ridge Regression model predicts. Daily figures are estimates, not recorded sales, so this demonstrates the method rather than proving real-world accuracy.';
const DEFAULT_WEATHER = ['Sunny', 'Cloudy', 'Rainy'];

/* ----------------------------------------------------------------- helpers */
const noon = (iso) => new Date(`${iso}T12:00:00`);
const isoOf = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const addDays = (iso, count) => { const date = noon(iso); date.setDate(date.getDate() + count); return isoOf(date); };
const weekdayName = (iso) => noon(iso).toLocaleDateString('en-GB', { weekday: 'long' });
const shortWeekday = (iso) => noon(iso).toLocaleDateString('en-GB', { weekday: 'short' });
const shortDate = (iso) => noon(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const longDate = (iso) => noon(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const initialsOf = (name) => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || 'U';
const count = (value) => Number(value).toLocaleString('en-LK');
const portionWord = (value) => (value === 1 ? 'portion' : 'portions');
const clampPortions = (value) => Math.max(0, Math.min(999, Math.round(value)));

// The five menu groups of the model, in the order of the page.
const GROUP_LABELS = {
  'Rice and curry portions': 'Rice and curry',
  'Fried rice portions': 'Fried rice',
  'Kottu/roti portions': 'Kottu and roti',
  'Short eats portions': 'Short eats',
  'Beverage servings': 'Drinks',
};
const groupLabel = (name) => GROUP_LABELS[name] || name;
const groupRank = (name) => { const index = Object.keys(GROUP_LABELS).indexOf(name); return index === -1 ? 99 : index; };
const sumExpected = (day) => day.dishes.reduce((sum, dish) => sum + dish.expected, 0);

function percentText(factor) {
  const percent = Math.round(Math.abs(factor - 1) * 100);
  return percent === 0 ? 'no change' : `${factor > 1 ? 'up' : 'down'} ${percent}%`;
}

// The expected orders of a dish built up from the model effects: an average day, then the weekday, then all other
// effects together, named after the strongest. The last bar is always the expected number.
function buildUp(effects, expected, weekday, weather) {
  const others = { weather: effects.weather, holiday: effects.holiday, season: effects.season };
  const otherFactor = others.weather * others.holiday * others.season;
  const average = expected / (effects.weekday * otherFactor);
  const strongest = Object.keys(others).sort((a, b) => Math.abs(Math.log(others[b])) - Math.abs(Math.log(others[a])))[0];
  const names = { weather: 'Weather', holiday: 'Holiday', season: 'Season' };
  const sentence = {
    weather: `${weather} weather, ${percentText(others.weather)}`,
    holiday: others.holiday === 1 ? 'No holiday' : `Holiday, ${percentText(others.holiday)}`,
    season: `Season, ${percentText(others.season)}`,
  };
  return {
    bars: [
      { key: 'average', value: Math.round(average), label: 'Average day', tone: 'is-usual' },
      { key: 'weekday', value: Math.round(average * effects.weekday), label: `${weekday}, ${percentText(effects.weekday)}`, tone: 'is-base' },
      { key: 'rest', value: expected, label: `${names[strongest]}, ${percentText(otherFactor)}`, tone: 'is-day' },
    ],
    notes: Object.keys(others).filter((key) => key !== strongest).map((key) => sentence[key]),
  };
}

function amountText(value, unit) {
  if (unit === 'units') return count(Math.round(value));
  const rounded = Math.round(value * 10000) / 10000;
  const digits = rounded > 0 && rounded < 0.005 ? 3 : 2;
  return `${rounded.toLocaleString('en-LK', { maximumFractionDigits: digits })} ${unit}`;
}

// The recipe times the portions; a repeated ingredient is added up once.
function ingredientLines(dish, portions) {
  const totals = new Map();
  dish.recipe.forEach((line) => {
    const key = `${line.ingredientId}|${line.unit}`;
    const entry = totals.get(key) || { key, name: ingredientById[line.ingredientId]?.name || line.ingredientId, unit: line.unit, amount: 0 };
    entry.amount += line.amount;
    totals.set(key, entry);
  });
  return [...totals.values()].map((entry) => ({ ...entry, total: entry.amount * portions }));
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function WeatherIcon({ name, size = 18, className }) {
  const lower = String(name).toLowerCase();
  const Icon = lower.includes('rain') ? CloudRain : lower.includes('sun') ? Sun : Cloud;
  return <Icon size={size} className={className} aria-hidden="true" />;
}

/* ------------------------------------------------------- shared stepper */
// Minus, number field and plus for the portions of one dish: whole numbers 0 to 999, and the field may be empty while typing.
function PrepareStepper({ id, value, onSet, name, fill = false }) {
  const [text, setText] = useState(null); // what the user typed; null shows the real number
  useEffect(() => { setText(null); }, [value]);
  const set = (next) => { setText(null); onSet(clampPortions(next)); };
  const onType = (event) => {
    const raw = event.target.value;
    if (raw === '') { setText(''); return; }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    set(parsed);
  };
  const forName = name ? `, ${name}` : '';
  return <div className={`fc-stepper${fill ? ' is-fill' : ''}`}>
    <button type="button" className="fc-step" onClick={() => set(value - 1)} disabled={value <= 0} aria-label={`One portion fewer${forName}`}><Minus size={18} aria-hidden="true" /></button>
    <input id={id} type="number" inputMode="numeric" min="0" max="999" step="1" value={text ?? String(value)} onChange={onType} onBlur={() => setText(null)} />
    <button type="button" className="fc-step" onClick={() => set(value + 1)} disabled={value >= 999} aria-label={`One portion more${forName}`}><Plus size={18} aria-hidden="true" /></button>
  </div>;
}

/* ------------------------------------------------------------------ dishes */
function DishTile({ row, selected, maxExpected, onChoose }) {
  const { dish, expected, prepare, below } = row;
  const colour = below ? '#c43a2c' : selected ? '#f2b632' : '#2a7a4f';
  return <li>
    <button type="button" className={`fc-dish${selected ? ' is-selected' : ''}`} aria-pressed={selected} onClick={() => onChoose(dish.id)}>
      <span className="fc-dish-photo"><Plate src={dish.image} size={132} ring={maxExpected > 0 ? expected / maxExpected : 0} thickness={8} gap={4} color={colour} /></span>
      <span className="fc-dish-name">{dish.name}</span>
      <span className="fc-dish-prepare">Prepare {prepare}</span>
      <span className="fc-dish-sub">{expected} expected, {below ? <b className="fc-below">{expected - prepare} below forecast</b> : `${prepare - expected} spare`}</span>
    </button>
  </li>;
}

function WhyBars({ bars }) {
  const top = Math.max(...bars.map((bar) => bar.value), 1);
  return <ul className="fc-why">
    {bars.map((bar) => <li key={bar.key}>
      <div className="fc-why-plot">
        <b className="fc-why-num">{bar.value}</b>
        <span className={`fc-why-bar ${bar.tone}`} style={{ height: `${Math.max(2, (bar.value / top) * 80)}px` }} aria-hidden="true" />
      </div>
      <span className="fc-why-label">{bar.label}</span>
    </li>)}
  </ul>;
}

function DishCard({ row, maxExpected, weekday, weather, effects, busiest, setPrepare, resetPrepare }) {
  const { dish, expected, prepare, suggested, below, inData } = row;
  const why = buildUp(effects, expected, weekday, weather);
  const colour = below ? '#c43a2c' : '#f2b632';
  const lines = ingredientLines(dish, prepare);
  const spare = prepare - expected;

  return <div className="fc-card-body">
    <div className="fc-card-top">
      <div className="fc-card-photo"><Plate src={dish.image} size={104} ring={maxExpected > 0 ? expected / maxExpected : 0} thickness={7} gap={3} color={colour} /></div>
      <div>
        <h2>{dish.name}</h2>
        <p>{busiest ? `Busiest dish on ${weekday}` : dish.category}</p>
      </div>
    </div>

    <div className="fc-prepare-row">
      <div>
        <label htmlFor="fc-prepare">Prepare</label>
        <p className="fc-prepare-sub">{expected} expected, {below ? <b className="fc-below">{-spare} below forecast</b> : `${spare} spare`}</p>
      </div>
      <PrepareStepper id="fc-prepare" value={prepare} onSet={(next) => setPrepare(dish.id, next)} />
    </div>
    {prepare !== suggested && <button type="button" className="fc-link fc-suggest" onClick={() => resetPrepare(dish.id)}>Use suggested {suggested}</button>}

    <h3 className="fc-card-h">Why {expected} orders</h3>
    <WhyBars bars={why.bars} />
    <p className="fc-why-notes">{why.notes.join('. ')}.</p>
    {!inData && <p className="fc-card-note">Biryani is not in the sales data. This is estimated from the fried rice forecast.</p>}

    <h3 className="fc-card-h">Ingredients for {prepare} {portionWord(prepare)}</h3>
    {prepare === 0 ? <p className="fc-card-none">Nothing to prepare, so no ingredients are needed.</p> : <ul className="fc-ing">
      {lines.map((line) => <li key={line.key}><span>{line.name}</span><b>{amountText(line.total, line.unit)}</b></li>)}
    </ul>}
  </div>;
}

/* --------------------------------------------------------------- tab: plan */
// Shown in place of the numbers while the dish forecast loads or when it fails. Never old sample numbers.
function DishStatus({ forecast }) {
  if (forecast.state === 'error') {
    return <div className="fc-dishwait is-error" role="alert">
      <Info size={20} aria-hidden="true" />
      <div><strong>The dish forecast is not available</strong>{forecast.message ? <p>{forecast.message}</p> : null}</div>
      <button type="button" className="fc-btn is-outline" onClick={forecast.retry}>Try again</button>
    </div>;
  }
  return <div className="fc-dishwait" role="status"><Loader2 size={20} className="fc-spin" aria-hidden="true" /> Working out the dish forecast{'\u2026'}</div>;
}

function GroupCells({ groups }) {
  const ordered = [...groups].sort((a, b) => groupRank(a.name) - groupRank(b.name));
  return <>
    <ul className="fc-groups">
      {ordered.map((group) => <li key={group.name}>
        <span className="fc-group-name">{groupLabel(group.name)}</span>
        <b className="fc-group-num">{count(group.predicted)}</b>
        <span className="fc-group-range">likely {count(group.low)} to {count(group.high)}</span>
      </li>)}
    </ul>
    {ordered.some((group) => !group.split) && <p className="fc-group-note">Rice and curry and drinks are not split into dishes on this page.</p>}
  </>;
}

const finiteNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const periodText = (iso) => noon(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

// The methods of dish_metrics.json with their average error (WAPE) on each test period.
function DishMethods({ metrics }) {
  const windows = Object.keys(metrics?.windows || {});
  const methods = windows.length ? Object.keys(metrics.windows[windows[0]].methods || {}).filter((name) => windows.every((key) => finiteNumber(metrics.windows[key]?.methods?.[name]?.wape_percent))) : [];
  if (!methods.length) return null;
  const error = (key, name) => Number(metrics.windows[key].methods[name].wape_percent);
  const lowest = Object.fromEntries(windows.map((key) => [key, Math.min(...methods.map((name) => error(key, name)))]));
  const pair = ['Poisson Regression', 'Customers x average per customer'];
  const simple = ['Average of the same weekday', '7-day average'];
  // Only said when the numbers show it: the two are within 0.3 points of each other and both are below every simple average.
  const aboutEqual = [...pair, ...simple].every((name) => methods.includes(name)) && windows.every((key) => {
    const [first, second] = pair.map((name) => error(key, name));
    return Math.abs(first - second) <= 0.3 && Math.max(first, second) < Math.min(...simple.map((name) => error(key, name)));
  });
  return <>
    <h3 className="fc-how-h">Methods we tested</h3>
    <div className="fc-cmp-wrap">
      <table className="fc-cmp">
        <caption>Average error, in percent of the portions sold. Lower is better.</caption>
        <thead>
          <tr>
            <th scope="col">Method</th>
            {windows.map((key) => <th scope="col" key={key}>{metrics.windows[key].from && metrics.windows[key].to ? <>{periodText(metrics.windows[key].from)}<small>to {periodText(metrics.windows[key].to)}</small></> : `Period ${key}`}</th>)}
          </tr>
        </thead>
        <tbody>
          {methods.map((name) => <tr key={name}>
            <th scope="row">{name}</th>
            {windows.map((key) => <td key={key} className={error(key, name) === lowest[key] ? 'is-best' : ''}>{error(key, name).toFixed(1)}%{error(key, name) === lowest[key] && <span className="fc-sr"> (lowest)</span>}</td>)}
          </tr>)}
        </tbody>
      </table>
    </div>
    {aboutEqual && <p className="fc-how-p">Two methods are about equal: the Poisson model and the customer model times the average per customer. Both use machine learning and beat the simple averages.</p>}
  </>;
}

function DishHow({ data, suggestion }) {
  const metrics = data?.metrics;
  const coverage = metrics?.range?.test_coverage_percent?.all;
  const target = metrics?.range?.target_percent;
  const inside = finiteNumber(coverage) && finiteNumber(target) && Number(coverage) >= Number(target) ? Math.floor(Number(target) / 10) : null;
  const customerError = suggestion.status === 'ready' && suggestion.errorPercent !== null && suggestion.errorPercent !== undefined && Number.isFinite(Number(suggestion.errorPercent));
  return <details className="fc-how">
    <summary>How this is worked out</summary>
    <ol className="fc-how-steps">
      <li>
        <b>Step 1, the model.</b> A Poisson Regression predicts the portions of five menu groups from the restaurant, the weekday, the weather, holiday or festival and the time of year. It does not use the customer number. It was trained on estimated daily sales.{finiteNumber(metrics?.testing_rows) ? ` It was tested on ${count(metrics.testing_rows)} test rows.` : ''}{inside !== null ? ` In tests, at least ${inside} of 10 results were inside the likely range.` : ''}
      </li>
      <li>
        <b>Step 2, the split.</b> {data?.shares_note || 'The groups are split into dishes with fixed shares.'} Rice and curry and drinks are not split into dishes on this page.
      </li>
      <li>
        <b>Step 3, the buffer.</b> Suggested portions add a safety buffer of {data?.suggested_buffer_percent}% to the expected portions of each dish and round up.
      </li>
    </ol>
    <DishMethods metrics={metrics} />
    <ul className="fc-how-warn">
      <li>Promotions are not included.</li>
      <li>{customerError ? `The customer model was wrong by about ${Math.round(Number(suggestion.errorPercent))}% on average on test days.` : 'The customer model\u2019s average error is not available right now.'}{suggestion.warning ? ` ${suggestion.warning}` : ''}</li>
      {metrics?.warning && <li>{metrics.warning}</li>}
    </ul>
  </details>;
}

function PlanTab({ active, isWide, forecast, selectedId, onChoose, cardOpen, onCloseCard, setPrepare, resetPrepare, suggestion, dayNote }) {
  const [category, setCategory] = useState('All');
  const [showAll, setShowAll] = useState(false);
  const { state, rows, day, data, weekday, weather } = forecast;
  const ready = state === 'ready' && rows.length > 0;
  const maxExpected = Math.max(1, ...rows.map((row) => row.expected));
  const selected = ready ? rows.find((row) => row.dish.id === selectedId) || rows[0] : null;
  const filtered = category === 'All' ? rows : rows.filter((row) => row.dish.category === category);
  const chosenIndex = selected ? filtered.findIndex((row) => row.dish.id === selected.dish.id) : -1;
  const expanded = showAll || category !== 'All' || chosenIndex >= FIRST_DISHES;
  const shown = expanded ? filtered : filtered.slice(0, FIRST_DISHES);
  const card = ready ? <DishCard key={selected.dish.id} row={selected} maxExpected={maxExpected} weekday={weekday} weather={weather} effects={day.effects} busiest={selected.dish.id === rows[0].dish.id} setPrepare={setPrepare} resetPrepare={resetPrepare} /> : null;

  return <>
    <div className="fc-content is-plan" role="tabpanel" id="fc-panel-plan" aria-labelledby="fc-tab-plan" hidden={!active}>
      <section className="fc-groups-wrap" aria-labelledby="fc-groups-title">
        <h2 className="fc-h2" id="fc-groups-title">Predicted sales by menu group</h2>
        <p className="fc-lead">A machine learning model (Poisson Regression) predicts these for the restaurant, day, weather and holiday.</p>
        {ready ? <GroupCells groups={day.groups} /> : <DishStatus forecast={forecast} />}
      </section>
      {ready && <>
        <div className="fc-toolbar">
          <div className="fc-pills" role="group" aria-label="Filter by category">
            <button type="button" className={`fc-filter${category === 'All' ? ' is-active' : ''}`} aria-pressed={category === 'All'} onClick={() => setCategory('All')}>All<b>{rows.length}</b></button>
            {menuCategories.map((name) => <button type="button" key={name} className={`fc-filter${category === name ? ' is-active' : ''}`} aria-pressed={category === name} onClick={() => setCategory(name)}>{name}</button>)}
          </div>
          <p className="fc-ring-hint">Fuller ring means more orders</p>
        </div>
        <ul className="fc-dish-grid">
          {shown.map((row) => <DishTile key={row.dish.id} row={row} selected={row.dish.id === selected.dish.id} maxExpected={maxExpected} onChoose={onChoose} />)}
        </ul>
        {!expanded && filtered.length > FIRST_DISHES && <div className="fc-more"><button type="button" className="fc-btn is-outline" onClick={() => setShowAll(true)}>Show all {filtered.length} dishes</button></div>}
      </>}
      {!isWide && <p className="fc-card-foot is-inline">{dayNote}</p>}

      {ready && <DishHow data={data} suggestion={suggestion} />}

      {ready && !isWide && cardOpen && <Dialog ariaLabel={`${selected.dish.name}, prepare`} onClose={onCloseCard}>{card}</Dialog>}
    </div>
    {isWide && <aside className="fc-card-col" hidden={!active} aria-label="Selected dish">
      <div className={`fc-card${ready ? '' : ' is-wait'}`}>{ready ? card : <p className="fc-card-none">The dish details appear when the dish forecast is ready.</p>}</div>
      <p className="fc-card-foot">{dayNote}</p>
    </aside>}
  </>;
}

/* ---------------------------------------------------- tab: ingredients needed */
// Kitchen basics stay out of the picture at first so it is not too full. They are listed under "More ingredients" and can be added one at a time.
const KITCHEN_BASICS = ['oil', 'spices', 'soy-sauce', 'onions', 'carrots', 'pickles', 'condiments', 'hot-dog-buns', 'sausages'];
const FIRST_INGREDIENT = 'chicken';
const CHANGE_FIRST = 5;
const FLOW = { width: 1000, height: 760, pitchLeft: 72, pitchRight: 40, gapLeft: 16, gapRight: 8, minBar: 6, minBand: 1.5 };

// Every dish with each ingredient of its recipe added up once.
const DISH_LINES = new Map(initialDishes.map((dish) => {
  const merged = new Map();
  dish.recipe.forEach((line) => {
    const entry = merged.get(line.ingredientId) || { id: line.ingredientId, unit: line.unit, perPortion: 0 };
    entry.perPortion += line.amount;
    merged.set(line.ingredientId, entry);
  });
  return [dish.id, [...merged.values()]];
}));

// kg and L with a few decimals; a small amount that is not 0 gets more decimals so it never shows as 0. Counted items have no unit.
function quantityText(value, unit, digits) {
  if (unit === 'units') return count(Math.round(value));
  const round = (places) => Math.round(value * 10 ** places) / 10 ** places;
  let places = digits;
  while (value > 0 && round(places) === 0 && places < 6) places += 1;
  return `${round(places).toLocaleString('en-LK', { maximumFractionDigits: places })} ${unit}`;
}

// All ingredients of the plan with amount, portions and the portions each category uses. The order follows the suggested numbers, so it does not jump while a number is edited.
function collectIngredients(rows) {
  const found = new Map();
  rows.forEach((row) => {
    DISH_LINES.get(row.dish.id).forEach((line) => {
      let item = found.get(line.id);
      if (!item) {
        item = { id: line.id, name: ingredientById[line.id]?.name || line.id, unit: line.unit, amount: 0, portions: 0, planned: 0, dishCount: 0, byCategory: {}, users: [] };
        found.set(line.id, item);
      }
      item.amount += line.perPortion * row.prepare;
      item.portions += row.prepare;
      item.planned += row.suggested;
      if (row.prepare > 0) item.dishCount += 1;
      item.byCategory[row.dish.category] = (item.byCategory[row.dish.category] || 0) + row.prepare;
      item.users.push({ row, perPortion: line.perPortion });
    });
  });
  return [...found.values()].sort((a, b) => b.planned - a.planned || a.name.localeCompare(b.name));
}

// One entry for each menu category: its dishes, the portions to prepare and the photo of its busiest dish (rows are sorted by expected orders).
function collectCategories(rows) {
  return menuCategories.map((name) => {
    const dishes = rows.filter((row) => row.dish.category === name);
    return { name, dishCount: dishes.length, total: dishes.reduce((sum, row) => sum + row.prepare, 0), photo: dishes[0]?.dish.image };
  });
}

// Pixels per portion, the same for every band. Found so the right-hand column fills the picture height for the suggested numbers.
function bandScale(items) {
  const planned = items.map((item) => item.planned);
  const height = (scale) => planned.reduce((sum, value) => sum + Math.max(value * scale + FLOW.gapRight, FLOW.pitchRight), 0);
  if (height(0) >= FLOW.height) return 0.1;
  let low = 0;
  let high = 5;
  for (let step = 0; step < 30; step += 1) {
    const middle = (low + high) / 2;
    if (height(middle) > FLOW.height) high = middle; else low = middle;
  }
  return low;
}

const sumOf = (list) => list.reduce((total, value) => total + value, 0);
const place = (value) => Math.round(value * 100) / 100;

// Where every bar, label slot and band goes. Slots are at least pitchLeft / pitchRight apart, so labels never overlap, however small a number is.
function layoutFlow(categories, items, scale) {
  const thick = (portions) => (portions > 0 ? Math.max(FLOW.minBand, portions * scale) : 0);
  const outOf = categories.map((category) => sumOf(items.map((item) => thick(item.byCategory[category.name] || 0))));
  const inOf = items.map((item) => sumOf(categories.map((category) => thick(item.byCategory[category.name] || 0))));
  const sizes = (sums, pitch, gap) => { const bars = sums.map((sum) => Math.max(sum, FLOW.minBar)); return { bars, slots: bars.map((bar) => Math.max(bar + gap, pitch)) }; };
  const left = sizes(outOf, FLOW.pitchLeft, FLOW.gapLeft);
  const right = sizes(inOf, FLOW.pitchRight, FLOW.gapRight);
  const height = Math.max(FLOW.height, sumOf(left.slots), sumOf(right.slots));
  const spread = ({ bars, slots }) => {
    const extra = (height - sumOf(slots)) / slots.length;
    let top = 0;
    return slots.map((slot, index) => {
      const size = slot + extra;
      const node = { top: place(top), height: place(size), barTop: place(top + (size - bars[index]) / 2), barHeight: place(bars[index]) };
      top += size;
      return node;
    });
  };
  const leftNodes = spread(left);
  const rightNodes = spread(right);
  const outCursor = leftNodes.map((node, index) => node.barTop + (node.barHeight - outOf[index]) / 2);
  const bands = [];
  items.forEach((item, itemIndex) => {
    let inCursor = rightNodes[itemIndex].barTop + (rightNodes[itemIndex].barHeight - inOf[itemIndex]) / 2;
    categories.forEach((category, categoryIndex) => {
      const size = thick(item.byCategory[category.name] || 0);
      if (size <= 0) return;
      const from = outCursor[categoryIndex];
      const middle = FLOW.width / 2;
      bands.push({ key: `${category.name}|${item.id}`, id: item.id, d: `M0 ${place(from)} C${middle} ${place(from)} ${middle} ${place(inCursor)} ${FLOW.width} ${place(inCursor)} L${FLOW.width} ${place(inCursor + size)} C${middle} ${place(inCursor + size)} ${middle} ${place(from + size)} 0 ${place(from + size)} Z` });
      outCursor[categoryIndex] += size;
      inCursor += size;
    });
  });
  return { height, left: leftNodes, right: rightNodes, bands };
}

const portionsLine = (item) => (item.portions > 0 ? `${count(item.portions)} ${portionWord(item.portions)}` : 'Not needed in this plan');

// Soft yellow bar: the dishes that use the chosen ingredient, each with its own stepper. They change the same numbers as the Dish plan tab.
function ChangeBar({ item, setPrepare, resetPrepare }) {
  const [all, setAll] = useState(false);
  const shown = all ? item.users : item.users.slice(0, CHANGE_FIRST);
  return <section className="fc-change" aria-label={`Dishes that use ${item.name.toLowerCase()}`}>
    <div className="fc-change-main">
      <h3>{quantityText(item.amount, item.unit, 1)} {item.name.toLowerCase()}</h3>
      <p>Change a dish and the amount updates.</p>
    </div>
    <ul className="fc-change-list">
      {shown.map(({ row, perPortion }) => {
        const { dish, expected, suggested, prepare, below } = row;
        const inputId = `fc-need-prepare-${dish.id}`;
        return <li key={dish.id}>
          <label htmlFor={inputId}>{dish.name}</label>
          <PrepareStepper id={inputId} value={prepare} onSet={(next) => setPrepare(dish.id, next)} name={dish.name} fill />
          <span className="fc-change-amount">{quantityText(perPortion * prepare, item.unit, 2)}</span>
          {below && <span className="fc-change-note"><b className="fc-below">{expected - prepare} below forecast</b></span>}
          {prepare !== suggested && <button type="button" className="fc-link" onClick={() => resetPrepare(dish.id)}>Use suggested {suggested}</button>}
        </li>;
      })}
    </ul>
    {item.users.length > CHANGE_FIRST && !all && <div className="fc-change-more"><button type="button" className="fc-btn is-outline" onClick={() => setAll(true)}>Show all {item.users.length} dishes</button></div>}
  </section>;
}

function IngredientsTab({ active, isWide, forecast, setPrepare, resetPrepare }) {
  const { rows } = forecast;
  const [chosen, setChosen] = useState(null);
  const [extra, setExtra] = useState(null); // a kitchen basic added to the picture
  const twoColumns = useMediaQuery('(min-width: 601px)');
  const all = useMemo(() => collectIngredients(rows), [rows]);
  const categories = useMemo(() => collectCategories(rows), [rows]);
  const basics = useMemo(() => all.filter((item) => KITCHEN_BASICS.includes(item.id)), [all]);
  const base = useMemo(() => all.filter((item) => !KITCHEN_BASICS.includes(item.id)), [all]);
  const picture = useMemo(() => { const added = extra && basics.find((item) => item.id === extra); return added ? [...base, added] : base; }, [base, basics, extra]);
  const scale = useMemo(() => bandScale(base), [base]);
  const flow = useMemo(() => layoutFlow(categories, picture, scale), [categories, picture, scale]);

  const selectedId = all.some((item) => item.id === chosen) ? chosen : (base.find((item) => item.id === FIRST_INGREDIENT) || base[0] || all[0])?.id;
  const selected = all.find((item) => item.id === selectedId);
  const choose = (id) => { setChosen(id); setExtra(KITCHEN_BASICS.includes(id) ? id : null); };

  const notes = <div className="fc-ing-notes">
    <p>Shared ingredients are added up once.</p>
    <p>Menu group sales are predicted by a model trained on estimated daily sales. The split into dishes and the recipe amounts are sample assumptions. Check them against your own recipes.</p>
  </div>;

  if (!selected) return <div className="fc-content is-wide" role="tabpanel" id="fc-panel-ingredients" aria-labelledby="fc-tab-ingredients" hidden={!active}>{forecast.state !== 'ready' && <DishStatus forecast={forecast} />}{notes}</div>;

  let body;
  if (isWide) {
    body = <>
      <p className="fc-ing-hint">Wider bands mean more portions use that ingredient</p>
      <div className="fc-flow-grid fc-flow-heads"><h2>Your menu</h2><span /><h2>What it needs</h2></div>
      <div className="fc-flow-grid fc-flow" role="group" aria-label="Menu categories and the ingredients they need" style={{ height: `${flow.height}px` }}>
        <ul className="fc-flow-left">
          {categories.map((category, index) => <li key={category.name} className="fc-cat" style={{ top: `${flow.left[index].top}px`, height: `${flow.left[index].height}px` }}>
            {category.photo && <img src={category.photo} alt="" width="60" height="60" />}
            <span className="fc-cat-text"><strong>{category.name}</strong><span>{category.dishCount} {category.dishCount === 1 ? 'dish' : 'dishes'}</span></span>
            <b className="fc-cat-total">{count(category.total)}</b>
            <i className={`fc-bar${category.total === 0 ? ' is-empty' : ''}`} style={{ top: `${flow.left[index].barTop - flow.left[index].top}px`, height: `${flow.left[index].barHeight}px` }} aria-hidden="true" />
          </li>)}
        </ul>
        <svg className="fc-flow-svg" viewBox={`0 0 ${FLOW.width} ${flow.height}`} preserveAspectRatio="none" width="100%" height={flow.height} aria-hidden="true" focusable="false">
          {flow.bands.filter((band) => band.id !== selected.id).map((band) => <path key={band.key} d={band.d} className="fc-band" />)}
          {flow.bands.filter((band) => band.id === selected.id).map((band) => <path key={band.key} d={band.d} className="fc-band is-on" />)}
        </svg>
        <ul className="fc-flow-right">
          {picture.map((item, index) => <li key={item.id} className="fc-ingrow" style={{ top: `${flow.right[index].top}px`, height: `${flow.right[index].height}px` }}>
            <i className={`fc-bar is-right${item.id === selected.id ? ' is-on' : ''}${item.portions === 0 ? ' is-empty' : ''}`} style={{ top: `${flow.right[index].barTop - flow.right[index].top}px`, height: `${flow.right[index].barHeight}px` }} aria-hidden="true" />
            <button type="button" className={`fc-ingbtn${item.id === selected.id ? ' is-on' : ''}`} aria-pressed={item.id === selected.id} onClick={() => choose(item.id)}>
              <span className="fc-ingbtn-text"><b>{item.name}</b> <span>{portionsLine(item)}</span></span>
              <span className="fc-ingbtn-amount">{quantityText(item.amount, item.unit, 1)}</span>
            </button>
          </li>)}
        </ul>
      </div>
      <ChangeBar key={selected.id} item={selected} setPrepare={setPrepare} resetPrepare={resetPrepare} />
      <section className="fc-basics" aria-label="More ingredients">
        <h2>More ingredients</h2>
        <p>Choose one to add it to the picture above.</p>
        <ul>
          {basics.map((item) => <li key={item.id}><button type="button" className={`fc-basic${item.id === selected.id ? ' is-on' : ''}`} aria-pressed={item.id === selected.id} onClick={() => choose(item.id)}><span>{item.name}</span><b>{quantityText(item.amount, item.unit, 1)}</b></button></li>)}
        </ul>
      </section>
    </>;
  } else {
    const columns = twoColumns ? 2 : 1;
    const selectedIndex = all.findIndex((item) => item.id === selected.id);
    const barAfter = Math.min(all.length - 1, selectedIndex - (selectedIndex % columns) + columns - 1);
    body = <>
      <h2 className="fc-sr">Ingredients needed</h2>
      <ul className="fc-need-list">
        {all.flatMap((item, index) => {
          const entries = [<li key={item.id}>
            <button type="button" className={`fc-needbtn${item.id === selected.id ? ' is-on' : ''}`} aria-pressed={item.id === selected.id} onClick={() => choose(item.id)}>
              <span className="fc-needbtn-text"><b>{item.name}</b><span>{item.portions > 0 ? `${portionsLine(item)}, ${item.dishCount} ${item.dishCount === 1 ? 'dish' : 'dishes'}` : portionsLine(item)}</span></span>
              <span className="fc-ingbtn-amount">{quantityText(item.amount, item.unit, 1)}</span>
            </button>
          </li>];
          if (index === barAfter) entries.push(<li key="change" className="fc-need-bar"><ChangeBar key={selected.id} item={selected} setPrepare={setPrepare} resetPrepare={resetPrepare} /></li>);
          return entries;
        })}
      </ul>
    </>;
  }

  return <div className="fc-content is-wide" role="tabpanel" id="fc-panel-ingredients" aria-labelledby="fc-tab-ingredients" hidden={!active}>
    {body}
    {notes}
  </div>;
}

/* -------------------------------------------------------------------- page */
export default function DemandForecastPage({ selectedDate, setSelectedDate, prepQuantities, setPrepQuantities, user, onLogout, onOpenInventory, onOpenSurplus }) {
  const [tab, setTab] = useState('plan');
  const [chosenId, setChosenId] = useState(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [restaurant, setRestaurant] = useState('');
  const holiday = useHoliday(); // the user's choice for a day, else the calendar
  const isHoliday = holiday.isHoliday(selectedDate);
  const [suggestion, setSuggestion] = useState({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const [dishes, setDishes] = useState({ status: 'idle' }); // the dish forecast of the seven days of the strip
  const [dishAttempt, setDishAttempt] = useState(0);
  const [stripStart, setStripStart] = useState(selectedDate);
  const tabRefs = useRef({});
  const mounted = useRef(true);
  const isWide = useMediaQuery('(min-width: 1200px)');
  const validDate = ISO_DATE.test(selectedDate || '');

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (isWide) setCardOpen(false); }, [isWide]);

  const loadOptions = useCallback(() => {
    setOptionsError('');
    setOptionsLoading(true);
    fetchForecastOptions()
      .then((data) => {
        if (!mounted.current) return;
        setOptions(data);
        setRestaurant((current) => current || data.restaurants?.[0] || '');
      })
      .catch((reason) => { if (mounted.current) setOptionsError(reason.message); })
      .finally(() => { if (mounted.current) setOptionsLoading(false); });
  }, []);
  useEffect(() => { loadOptions(); }, [loadOptions]);

  // The weather of each day: the user's own choice, else the live forecast. Requests wait while it is loading.
  const fallbackWeather = !options?.weather || options.weather.includes('Sunny') ? 'Sunny' : options.weather[0];
  const sky = useWeather(restaurant, Boolean(options), fallbackWeather);
  const weather = sky.weatherFor(selectedDate);
  const weatherSource = sky.sourceFor(selectedDate);
  const weatherLoading = weatherSource === 'loading';

  // Asks the customer model for the four choices. Waits a moment after a change and ignores late answers from older choices.
  useEffect(() => {
    if (!options || !restaurant || !validDate) return undefined;
    let stale = false;
    setSuggestion({ status: 'loading' });
    if (weatherLoading) return undefined;
    const timer = setTimeout(() => {
      fetchCustomerSuggestion({ restaurant_name: restaurant, forecast_date: selectedDate, weather, is_holiday: isHoliday })
        .then((data) => { if (!stale && mounted.current) setSuggestion({ status: 'ready', value: data.customers, errorPercent: data.average_error_percent, warning: data.warning, date: selectedDate }); })
        .catch(() => { if (!stale && mounted.current) setSuggestion({ status: 'error' }); });
    }, ASK_DELAY);
    return () => { stale = true; clearTimeout(timer); };
  }, [options, restaurant, selectedDate, weather, weatherLoading, isHoliday, validDate, attempt]);

  const retry = () => { if (!options) loadOptions(); else setAttempt((value) => value + 1); };

  const weekday = validDate ? weekdayName(selectedDate) : '';

  // Typed portions belong to one restaurant and one date. Changing the weather or the holiday keeps them.
  const prepKey = (id) => `${restaurant}|${selectedDate}|${id}`;
  const setPrepare = (id, value) => setPrepQuantities((previous) => ({ ...previous, [prepKey(id)]: value }));
  const resetPrepare = (id) => setPrepQuantities((previous) => { const next = { ...previous }; delete next[prepKey(id)]; return next; });
  const chooseDish = (id) => { setChosenId(id); if (!isWide) setCardOpen(true); };

  /* the seven days */
  const inStrip = validDate && stripStart >= todayISO() && selectedDate >= stripStart && selectedDate <= addDays(stripStart, STRIP_DAYS - 1);
  useEffect(() => { if (validDate && !inStrip) setStripStart(selectedDate); }, [validDate, inStrip, selectedDate]);
  const firstDay = inStrip || !validDate ? stripStart : selectedDate;
  const weekDates = useMemo(() => Array.from({ length: STRIP_DAYS }, (_, index) => addDays(firstDay, index)), [firstDay]);
  const weekSky = weekDates.map((date) => sky.weatherFor(date)).join(',');
  const weekWeather = useMemo(() => { const values = weekSky.split(','); return Object.fromEntries(weekDates.map((date, index) => [date, values[index]])); }, [weekDates, weekSky]);

  /* the dish forecast: one request gives the seven days of the strip. It is asked again when the restaurant, the weather
     of a day, the holiday of a day or the first day of the strip changes. */
  const holidayKey = weekDates.filter((date) => holiday.isHoliday(date)).join(',');
  const requestKey = `${restaurant}|${firstDay}|${weekSky}|${holidayKey}`;
  useEffect(() => {
    if (!options || !restaurant || !validDate) return undefined;
    let stale = false;
    setDishes({ status: 'loading', key: requestKey });
    if (weatherLoading) return undefined;
    const timer = setTimeout(() => {
      fetchDishForecast({ restaurant_name: restaurant, start_date: firstDay, daily_weather: weekSky.split(','), holiday_dates: holidayKey ? holidayKey.split(',') : [], days: STRIP_DAYS })
        .then((data) => { if (!stale && mounted.current) setDishes({ status: 'ready', key: requestKey, data }); })
        .catch((reason) => { if (!stale && mounted.current) setDishes({ status: 'error', key: requestKey, message: reason.message }); });
    }, ASK_DELAY);
    return () => { stale = true; clearTimeout(timer); };
  }, [options, restaurant, firstDay, weekSky, weatherLoading, holidayKey, validDate, requestKey, dishAttempt]);

  // Only an answer to the current choices counts; an older one is never shown.
  let dishState = 'loading';
  if (optionsError) dishState = 'error';
  else if (options && !weatherLoading && dishes.key === requestKey && dishes.status !== 'idle') dishState = dishes.status;
  const dishData = dishState === 'ready' ? dishes.data : null;
  const dayData = dishData?.days.find((entry) => entry.date === selectedDate) || null;
  if (dishState === 'ready' && !dayData) dishState = 'loading';

  const rows = useMemo(() => {
    if (!dayData) return [];
    const byId = Object.fromEntries(dayData.dishes.map((entry) => [entry.id, entry]));
    return initialDishes
      .filter((dish) => byId[dish.id])
      .map((dish, order) => ({ dish, order, expected: byId[dish.id].expected, suggested: byId[dish.id].suggested, inData: byId[dish.id].in_data }))
      .sort((a, b) => b.expected - a.expected || a.order - b.order)
      .map((row) => {
        const typed = prepQuantities[`${restaurant}|${selectedDate}|${row.dish.id}`];
        const prepare = Number.isFinite(typed) ? typed : row.suggested;
        return { ...row, prepare, below: prepare < row.expected };
      });
  }, [dayData, prepQuantities, restaurant, selectedDate]);
  const ready = dishState === 'ready' && rows.length > 0;
  const totalPrepare = rows.reduce((sum, row) => sum + row.prepare, 0);
  const totalExpected = rows.reduce((sum, row) => sum + row.expected, 0);
  const difference = totalPrepare - totalExpected;
  const days = weekDates.map((date) => {
    const entry = dishData?.days.find((item) => item.date === date);
    return { date, total: entry ? sumExpected(entry) : null };
  });
  const retryDish = () => { if (!options) loadOptions(); else setDishAttempt((value) => value + 1); };
  const forecast = { state: ready ? 'ready' : dishState === 'ready' ? 'loading' : dishState, rows, day: dayData, data: dishData, weekday, weather, retry: retryDish, message: optionsError || (dishes.key === requestKey && dishes.status === 'error' ? dishes.message : '') };

  const changeDate = (value) => { if (ISO_DATE.test(value) && value >= todayISO()) setSelectedDate(value); };

  const goTo = (id, { focus = false } = {}) => {
    setTab(id);
    if (focus) window.requestAnimationFrame(() => tabRefs.current[id]?.focus());
  };
  const onTabKeyDown = (event) => {
    const index = TABS.findIndex((entry) => entry.id === tab);
    let next = null;
    if (event.key === 'ArrowRight') next = TABS[(index + 1) % TABS.length];
    else if (event.key === 'ArrowLeft') next = TABS[(index + TABS.length - 1) % TABS.length];
    else if (event.key === 'Home') next = TABS[0];
    else if (event.key === 'End') next = TABS[TABS.length - 1];
    if (!next) return;
    event.preventDefault();
    goTo(next.id, { focus: true });
  };

  const name = user?.full_name || '';
  const restaurants = options?.restaurants ?? [];
  const weatherChoices = options?.weather ?? DEFAULT_WEATHER;
  const controlsOff = !options;
  // loading, ready or error: what the customer number is doing right now
  let customerState = 'error';
  if (options && suggestion.status === 'ready') customerState = 'ready';
  else if (!optionsError && (optionsLoading || (options && (suggestion.status === 'loading' || (suggestion.status === 'idle' && Boolean(restaurant)))))) customerState = 'loading';
  const heroCustomers = { status: customerState, value: suggestion.value };
  let customerLine;
  if (customerState === 'loading') customerLine = <span className="fc-customers-wait" role="status"><Loader2 size={20} className="fc-spin" aria-hidden="true" /> Working out customers…</span>;
  else if (customerState === 'ready') customerLine = <strong className="fc-customers-main">{count(suggestion.value)} {suggestion.value === 1 ? 'customer' : 'customers'} expected</strong>;
  else customerLine = <span className="fc-customers-fail" role="status"><strong className="fc-customers-main is-off">Customer number not available</strong><button type="button" className="fc-btn is-yellow is-small" onClick={retry}>Try again</button></span>;

  const dayNote = 'Predicted from estimated sales, not recorded sales.';
  const noDay = dishState === 'error' ? '\u2014' : '\u2026';
  const spareText = difference >= 0 ? `${count(difference)} ${portionWord(difference)} spare.` : `${count(-difference)} ${portionWord(-difference)} short.`;

  return <div className={`fc-page${isWide && tab === 'plan' ? ' has-card' : ''}`}>
    <div className="fc-forest" aria-hidden="true" />

    <header className="fc-header">
      <div className="fc-brand"><img src="/smartplate-logo.svg" alt="" width="36" height="36" /><span>SmartPlate</span></div>
      <nav className="fc-nav" aria-label="Main components">
        <button type="button" className="fc-nav-link is-active" aria-current="page">Demand forecast</button>
        <button type="button" className="fc-nav-link" onClick={onOpenInventory}>Inventory</button>
        <button type="button" className="fc-nav-link" onClick={onOpenSurplus}>Bidding</button>
      </nav>
      <div className="fc-user">
        <span className="fc-avatar" aria-hidden="true">{initialsOf(name)}</span>
        <span className="fc-user-name">{name}</span>
        <button type="button" className="fc-logout" onClick={onLogout} aria-label="Log out" title="Log out"><LogOut size={19} aria-hidden="true" /></button>
      </div>
    </header>

    <section className="fc-hero-wrap" aria-label="Demand summary">
      <div className="fc-hero-main">
        <p className="fc-big" aria-hidden="true">{ready ? count(totalPrepare) : noDay}</p>
        <div className="fc-hero-text">
          {ready
            ? <h1><span className="fc-sr">{count(totalPrepare)} </span>{totalPrepare === 1 ? 'portion' : 'portions'} to prepare for {weekday || 'the chosen day'}</h1>
            : <h1>{dishState === 'error' ? 'The dish forecast is not available' : `Working out the portions for ${weekday || 'the chosen day'}`}</h1>}
          <p>{ready ? `${count(totalExpected)} orders expected. ${spareText}` : dishState === 'error' ? 'Use Try again on the Dish plan tab.' : 'Please wait a moment.'}</p>
        </div>
      </div>

      <div className="fc-controls">
        <div className="fc-field is-restaurant">
          <label className="fc-label" htmlFor="fc-restaurant">Restaurant</label>
          <div className="fc-select">
            <select id="fc-restaurant" value={restaurant} onChange={(event) => setRestaurant(event.target.value)} disabled={controlsOff}>
              {restaurants.length === 0 ? <option value="">{optionsLoading ? 'Loading…' : 'Not available'}</option> : restaurants.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
            </select>
            <ChevronDown size={20} aria-hidden="true" />
          </div>
        </div>
        <div className="fc-field is-date">
          <label className="fc-label" htmlFor="fc-date">Date</label>
          <input id="fc-date" className="fc-date" type="date" min={todayISO()} value={selectedDate} onChange={(event) => changeDate(event.target.value)} />
          <p className="fc-field-note"><DateNote date={selectedDate} onAuto={() => setSelectedDate(isoDaysFromNow(1))} linkClass="fc-note-link" /></p>
        </div>
        <div className="fc-field is-weather">
          <span className="fc-label" id="fc-weather-label">Weather</span>
          <div className="fc-seg" role="radiogroup" aria-labelledby="fc-weather-label">
            {weatherChoices.map((entry) => <label key={entry} className={`fc-seg-opt${!weatherLoading && weather === entry ? ' is-on' : ''}${controlsOff ? ' is-off' : ''}`}>
              <input type="radio" name="fc-weather" value={entry} checked={!weatherLoading && weather === entry} onChange={() => sky.choose(entry)} disabled={controlsOff} />
              <WeatherIcon name={entry} /><span>{entry}</span>
            </label>)}
          </div>
          {options && <p className="fc-field-note" aria-live="polite"><WeatherNote weather={sky} date={selectedDate} value={weather} linkClass="fc-note-link" /></p>}
        </div>
        <div className="fc-field is-holiday">
          <span className="fc-label" id="fc-holiday-label">Holiday or festival</span>
          <label className="fc-switch">
            <input type="checkbox" role="switch" checked={isHoliday} onChange={(event) => holiday.choose(selectedDate, event.target.checked)} aria-labelledby="fc-holiday-label" />
            <span className="fc-track" aria-hidden="true"><span className="fc-thumb" /></span>
            <span className="fc-switch-text">{isHoliday ? 'Yes' : 'No'}</span>
          </label>
          <p className="fc-field-note" aria-live="polite"><HolidayNote holiday={holiday} date={selectedDate} linkClass="fc-note-link" /></p>
        </div>
      </div>

      <div className="fc-customers" aria-live="polite">
        {customerLine}
        <span className="fc-customers-note">From the customer model. Weather and holidays change the dishes too.</span>
      </div>

      <ul className="fc-days" aria-label="Choose a day">
        {days.map((day) => {
          const known = ['own', 'forecast'].includes(sky.sourceFor(day.date));
          const orders = day.total === null ? 'orders not ready' : `${count(day.total)} orders expected`;
          const special = holidayName(day.date);
          return <li key={day.date}>
            <button type="button" className={`fc-day${day.date === selectedDate ? ' is-on' : ''}`} aria-pressed={day.date === selectedDate} onClick={() => setSelectedDate(day.date)} title={special || undefined} aria-label={`${longDate(day.date)}, ${special ? `${special}, ` : ''}${orders}, ${known ? `${weekWeather[day.date]} weather` : 'no weather forecast'}`}>
              {known && <WeatherIcon name={weekWeather[day.date]} size={16} className="fc-day-sky" />}
              <span className="fc-day-name">{shortWeekday(day.date)}{special && <Star size={12} fill="currentColor" className="fc-day-star" aria-hidden="true" />}</span>
              <span className="fc-day-date">{shortDate(day.date)}</span>
              <b className="fc-day-total">{day.total === null ? noDay : count(day.total)}</b>
            </button>
          </li>;
        })}
      </ul>
    </section>

    <div className="fc-tabs" role="tablist" aria-label="Forecast sections" onKeyDown={onTabKeyDown}>
      {TABS.map((entry) => <button type="button" key={entry.id} id={`fc-tab-${entry.id}`} ref={(node) => { tabRefs.current[entry.id] = node; }} role="tab" aria-selected={tab === entry.id} aria-controls={`fc-panel-${entry.id}`} tabIndex={tab === entry.id ? 0 : -1} className={`fc-tab${tab === entry.id ? ' is-active' : ''}`} onClick={() => goTo(entry.id)}>{entry.label}</button>)}
    </div>

    {validDate && <PlanTab active={tab === 'plan'} isWide={isWide} forecast={forecast} selectedId={chosenId} onChoose={chooseDish} cardOpen={cardOpen} onCloseCard={() => setCardOpen(false)} setPrepare={setPrepare} resetPrepare={resetPrepare} suggestion={suggestion} dayNote={dayNote} />}
    {validDate && <IngredientsTab active={tab === 'ingredients'} isWide={isWide} forecast={forecast} setPrepare={setPrepare} resetPrepare={resetPrepare} />}
    <div className="fc-content is-wide" role="tabpanel" id="fc-panel-daily" aria-labelledby="fc-tab-daily" hidden={tab !== 'daily'}>
      <IngredientForecastPanel selectedDate={selectedDate} onSelectDate={setSelectedDate} weekDates={weekDates} isWide={isWide} options={options} optionsError={optionsError} optionsLoading={optionsLoading} onRetryOptions={loadOptions} restaurant={restaurant} weekWeather={weekWeather} weatherLoading={weatherLoading} ownWeather={weatherSource === 'own' ? weather : ''} fallbackWeather={fallbackWeather} holidayKey={holidayKey} heroCustomers={heroCustomers} customerErrorPercent={suggestion.errorPercent} />
    </div>

    <div className="fc-notice-wrap"><div className="fc-notice"><Info size={16} aria-hidden="true" /><span>{NOTICE}</span></div></div>
  </div>;
}
