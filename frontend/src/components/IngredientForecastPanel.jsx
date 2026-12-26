import React, { useEffect, useMemo, useRef, useState } from 'react';
import { History, Info, Loader2, Minus, Plus, Search } from 'lucide-react';
import { fetchConsumptionForecast, fetchCustomerSuggestion, fetchTypicalUse } from '../services/api.js';
import Dialog from './FcDialog.jsx';

const BUFFER_OPTIONS = [0, 5, 10, 15, 20];
const WHOLE_UNITS = ['piece', 'loaf_450g'];
const MAX_CUSTOMERS = 100000;
const FIRST_ROWS = 12;
const READY_ITEMS = 8;
const NO_HISTORY = {};

const noon = (iso) => new Date(`${iso}T12:00:00`);
const dayName = (iso) => noon(iso).toLocaleDateString('en-GB', { weekday: 'short' });
const dayLong = (iso) => noon(iso).toLocaleDateString('en-GB', { weekday: 'long' });
const dayDate = (iso) => noon(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const dayFull = (iso) => noon(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const count = (value) => Number(value).toLocaleString('en-LK');

// "Fish (mixed, planning proxy)" -> "Fish", "Red dhal / parippu" -> "Red dhal". The API always gets the original name.
const shortName = (name) => String(name).replace(/\s*\(.*?\)\s*/g, ' ').split(' / ')[0].trim();

const isWhole = (unit) => WHOLE_UNITS.includes(unit);
function unitWord(unit, value) {
  if (unit === 'kg') return 'kg';
  if (unit === 'litre') return 'L';
  if (unit === 'loaf_450g') return Math.round(value) === 1 ? 'loaf' : 'loaves';
  return '';
}
// Whole items are whole numbers; others show at most 1 decimal, and 2 below 1.
function numberText(value, unit) {
  if (!Number.isFinite(value)) return '\u2014';
  if (isWhole(unit)) return Math.round(value).toLocaleString('en-LK');
  return value.toLocaleString('en-LK', { maximumFractionDigits: Math.abs(value) < 1 ? 2 : 1 });
}
function amountText(value, unit) {
  const word = unitWord(unit, value);
  return word ? `${numberText(value, unit)} ${word}` : numberText(value, unit);
}

// Predicted use plus a safety buffer; whole items are rounded up so the kitchen never under-prepares.
function preparedQuantity(predicted, unit, bufferPercent) {
  const withBuffer = predicted * (1 + bufferPercent / 100);
  return WHOLE_UNITS.includes(unit) ? Math.ceil(withBuffer - 1e-9) : Math.round(withBuffer * 100) / 100;
}

const validQty = (value) => value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;

// Only the typed numbers go to the API; empty fields are filled by the backend with the restaurant's typical amounts.
function historyPayload(entries) {
  const payload = {};
  Object.keys(entries).sort().forEach((ingredient) => {
    const entry = {};
    if (validQty(entries[ingredient]?.previous_day_qty)) entry.previous_day_qty = Number(entries[ingredient].previous_day_qty);
    if (validQty(entries[ingredient]?.avg_7day_qty)) entry.avg_7day_qty = Number(entries[ingredient].avg_7day_qty);
    if (Object.keys(entry).length) payload[ingredient] = entry;
  });
  return payload;
}

function Note({ tone = 'info', children, role }) {
  return <div className={`fc-callout is-${tone}`} role={role}><Info size={16} aria-hidden="true" /><span>{children}</span></div>;
}

// One day of the week: customers first (a typed number or the model's suggestion), then the ingredient forecast.
async function predictDay(date, choices, knownCustomers) {
  const isHoliday = choices.holidayDate === date;
  let customers = knownCustomers;
  if (customers === null || customers === undefined) {
    try {
      const suggestion = await fetchCustomerSuggestion({ restaurant_name: choices.restaurant, forecast_date: date, weather: choices.weather, is_holiday: isHoliday });
      customers = suggestion.customers;
    } catch (reason) {
      return { status: 'error', customers: null, message: reason.message };
    }
  }
  try {
    const data = await fetchConsumptionForecast({
      restaurant_name: choices.restaurant,
      forecast_date: date,
      estimated_customers: customers,
      weather: choices.weather,
      is_holiday: isHoliday,
      history: choices.history,
    });
    return { status: 'ok', customers, forecasts: Object.fromEntries(data.forecasts.map((row) => [row.ingredient, row.predicted_qty])) };
  } catch (reason) {
    return { status: 'error', customers, message: reason.message };
  }
}

/* ------------------------------------------------- check recent use (dialog) */
function RecentUseDialog({ ingredients, restaurant, history, typical, onChange, onClear, onClose }) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const shown = ingredients.filter((item) => !needle || item.name.toLowerCase().includes(needle) || shortName(item.name).toLowerCase().includes(needle));
  const amounts = typical?.status === 'ready' ? typical.amounts : null;
  const placeholder = (item) => (amounts && Number.isFinite(amounts[item.name]) ? numberText(amounts[item.name], item.unit) : 'typical');

  return <Dialog ariaLabel="Check recent use" onClose={onClose} wide>
    <h2 className="fc-h2">Check recent use</h2>
    <p className="fc-lead is-small">Empty fields use this restaurant&rsquo;s typical amounts. Type real amounts for a better forecast.</p>
    <p className="fc-rec-sub">For {restaurant}. Typical amounts are estimates from the model&rsquo;s training data, not recorded sales.{typical?.status === 'loading' ? ' Loading typical amounts\u2026' : ''}{typical?.status === 'error' ? ' The typical amounts could not be loaded.' : ''}</p>
    <div className="fc-rec-search">
      <Search size={18} aria-hidden="true" />
      <label className="fc-sr" htmlFor="fc-rec-search">Search ingredients</label>
      <input id="fc-rec-search" type="search" placeholder="Search ingredients" value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" />
    </div>
    <div className="fc-rec-scroll">
      <table className="fc-rec">
        <thead><tr><th scope="col">Ingredient</th><th scope="col">Yesterday</th><th scope="col">7-day average</th></tr></thead>
        <tbody>
          {shown.map((item) => <tr key={item.name}>
            <th scope="row"><span>{shortName(item.name)}</span><small>{unitWord(item.unit, 2) || 'pieces'}</small></th>
            <td><input type="number" inputMode="decimal" min="0" step="any" placeholder={placeholder(item)} aria-label={`Yesterday's use of ${shortName(item.name)}`} value={history[item.name]?.previous_day_qty ?? ''} onChange={(event) => onChange(item.name, 'previous_day_qty', event.target.value)} /></td>
            <td><input type="number" inputMode="decimal" min="0" step="any" placeholder={placeholder(item)} aria-label={`7-day average use of ${shortName(item.name)}`} value={history[item.name]?.avg_7day_qty ?? ''} onChange={(event) => onChange(item.name, 'avg_7day_qty', event.target.value)} /></td>
          </tr>)}
        </tbody>
      </table>
      {shown.length === 0 && <p className="fc-rec-none" role="status">No ingredient matches &ldquo;{query}&rdquo;.</p>}
    </div>
    <div className="fc-rec-foot">
      <button type="button" className="fc-btn is-outline" onClick={onClear}>Clear all</button>
      <button type="button" className="fc-btn is-forest" onClick={onClose}>Done</button>
    </div>
  </Dialog>;
}

/* ------------------------------------------------------------- week table */
function WeekTable({ result, focusDate, ingredients, showAll, onToggleAll, onRetryDay, onSelectDate, dates, isWide }) {
  const { days } = result;
  const complete = dates.every((date) => days[date]?.status === 'ok');
  const rows = useMemo(() => {
    const list = ingredients.map((item) => {
      const values = dates.map((date) => (days[date]?.status === 'ok' ? days[date].forecasts[item.name] ?? 0 : null));
      const present = values.filter((value) => value !== null);
      const focus = days[focusDate]?.status === 'ok' ? days[focusDate].forecasts[item.name] ?? 0 : present.reduce((sum, value) => sum + value, 0);
      return { item, values, max: Math.max(0, ...present), focus, total: complete ? values.reduce((sum, value) => sum + value, 0) : null };
    });
    return list.sort((a, b) => b.focus - a.focus || a.item.name.localeCompare(b.item.name));
  }, [ingredients, dates, days, focusDate, complete]);
  const shown = showAll ? rows : rows.slice(0, FIRST_ROWS);

  return <>
    {!isWide && <div className="fc-wk-days" role="group" aria-label="Choose a day">
      {dates.map((date) => <button type="button" key={date} className={`fc-wk-daybtn${date === focusDate ? ' is-on' : ''}`} aria-pressed={date === focusDate} onClick={() => onSelectDate(date)} aria-label={dayFull(date)}>
        <span>{dayName(date)}</span><small>{dayDate(date)}</small>
      </button>)}
    </div>}
    <table className="fc-wk">
      <caption className="fc-sr">Predicted use of each ingredient for each of the seven days, and for the whole week. Bars are scaled inside each row.</caption>
      <thead>
        <tr>
          <th scope="col" className="fc-wk-name"><span className="fc-sr">Ingredient</span><span aria-hidden="true">Customers</span></th>
          {dates.map((date) => {
            const day = days[date];
            const on = date === focusDate;
            const known = day && day.customers !== null && day.customers !== undefined;
            return <th scope="col" key={date} className={`fc-wk-day${on ? ' is-focus' : ''}`}>
              <span className={`fc-wk-dayhead${on ? ' is-focus' : ''}`}>
                <span className="fc-sr">{dayFull(date)}{known ? `, ${count(day.customers)} customers` : ''}{on ? ', selected day' : ''}</span>
                <span aria-hidden="true">{dayName(date)}</span>
                <b aria-hidden="true">{known ? count(day.customers) : day?.status === 'error' ? '\u2014' : '\u2026'}</b>
              </span>
              {day?.status === 'error' && <span className="fc-wk-fail">
                <span>Not available</span>
                <button type="button" className="fc-wk-retry" onClick={() => onRetryDay(date)} aria-label={`Try again for ${dayLong(date)}`}>Try again</button>
              </span>}
            </th>;
          })}
          <th scope="col" className="fc-wk-total">Whole week</th>
        </tr>
      </thead>
      <tbody>
        {shown.map(({ item, values, max, total }) => <tr key={item.name}>
          <th scope="row" className="fc-wk-name">{shortName(item.name)}</th>
          {dates.map((date, index) => {
            const value = values[index];
            const on = date === focusDate;
            return <td key={date} className={`fc-wk-cell${on ? ' is-focus' : ''}`}>
              <div className="fc-wk-box">
                {value !== null
                  ? <>
                    <i className="fc-wk-bar" style={{ height: `${max > 0 ? Math.min(100, (value / max) * 100) : 0}%` }} aria-hidden="true" />
                    <span className="fc-wk-num">{numberText(value, item.unit)}<span className="fc-sr"> {unitWord(item.unit, value)}</span></span>
                  </>
                  : <span className="fc-wk-num is-none">{'\u2014'}<span className="fc-sr"> {days[date]?.status === 'error' ? 'Not available' : 'Waiting'}</span></span>}
              </div>
            </td>;
          })}
          <td className="fc-wk-total">
            {total === null
              ? <><b>{'\u2014'}</b><span className="fc-wk-sub">week not complete</span></>
              : <><b>{amountText(total, item.unit)}</b><span className="fc-wk-sub">predicted</span></>}
          </td>
        </tr>)}
      </tbody>
    </table>
    {rows.length > FIRST_ROWS && <div className="fc-more"><button type="button" className="fc-btn is-outline" aria-expanded={showAll} onClick={onToggleAll}>{showAll ? 'Show fewer ingredients' : `Show all ${rows.length} ingredients`}</button></div>}
  </>;
}

/* ---------------------------------------------------------- get ready bar */
function ReadyBar({ day, focusDate, ingredients, bufferPercent }) {
  const [open, setOpen] = useState(false);
  const list = useMemo(() => ingredients
    .map((item) => ({ item, predicted: day.forecasts[item.name] ?? 0 }))
    .filter((row) => row.predicted > 0)
    .map((row) => ({ ...row, prepare: preparedQuantity(row.predicted, row.item.unit, bufferPercent) }))
    .sort((a, b) => b.predicted - a.predicted), [ingredients, day, bufferPercent]);
  const shown = open ? list : list.slice(0, READY_ITEMS);

  return <section className={`fc-ready${open ? ' is-open' : ''}`} aria-labelledby="fc-ready-title">
    <div className="fc-ready-title">
      <h3 id="fc-ready-title">Get ready for {dayLong(focusDate)}</h3>
      <p>Includes the {bufferPercent}% buffer</p>
    </div>
    <ul className="fc-ready-items">
      {shown.map(({ item, predicted, prepare }) => <li key={item.name}>
        <span className="fc-ready-name">{shortName(item.name)}</span>
        <b>{amountText(prepare, item.unit)}</b>
        <small>predicted {amountText(predicted, item.unit)}</small>
      </li>)}
    </ul>
    {list.length > READY_ITEMS && <button type="button" className="fc-btn is-forest fc-ready-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Show fewer' : `See all ${list.length}`}</button>}
  </section>;
}

/* ------------------------------------------------------------------- panel */
// Restaurant, weather and holiday come from the page header; the page also loads the options once and hands them down.
// heroCustomers = { status: 'loading' | 'ready' | 'error', value }: the customer number of the selected day from the header.
// weekDates = the seven days of the header's day strip.
export default function IngredientForecastPanel({ selectedDate, onSelectDate, weekDates, isWide, options, optionsError, optionsLoading, onRetryOptions, restaurant, weather, isHoliday, heroCustomers }) {
  const [typedByDate, setTypedByDate] = useState({}); // customers typed for one day each
  const [bufferPercent, setBufferPercent] = useState(10);
  const [historyBy, setHistoryBy] = useState({}); // restaurant -> ingredient -> { previous_day_qty, avg_7day_qty }
  const [result, setResult] = useState(null); // { choices, days: { date: { status, customers, forecasts } } }
  const [progress, setProgress] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [typical, setTypical] = useState({}); // restaurant -> { status, amounts }
  const runId = useRef(0);
  const mounted = useRef(true);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Typed customer numbers belong to one restaurant.
  useEffect(() => { setTypedByDate({}); }, [restaurant]);

  const ingredients = options?.ingredients ?? [];
  const history = historyBy[restaurant] || NO_HISTORY;
  const payload = useMemo(() => historyPayload(history), [history]);
  const historyKey = JSON.stringify(payload);
  const typedCount = Object.keys(payload).length;

  const heroReady = heroCustomers?.status === 'ready';
  const own = Object.prototype.hasOwnProperty.call(typedByDate, selectedDate);
  const customers = own ? typedByDate[selectedDate] : heroReady ? String(heroCustomers.value) : '';
  const customersOk = customers.trim() !== '' && Number.isFinite(Number(customers)) && Number(customers) >= 0 && Number(customers) <= MAX_CUSTOMERS;
  const customersValue = customersOk ? Math.round(Number(customers)) : null;
  const running = progress !== null;
  const canPredict = Boolean(restaurant) && customersOk && !running && weekDates.length > 0;
  const showUse = heroReady && own && String(heroCustomers.value) !== typedByDate[selectedDate];

  const weekKey = weekDates.join(',');
  const holidayDate = isHoliday ? selectedDate : null;
  const used = result?.choices;
  const usedCustomers = result?.days[selectedDate]?.customers;
  const stale = Boolean(result && used && (
    used.restaurant !== restaurant || used.weather !== weather || used.weekKey !== weekKey || used.holidayDate !== holidayDate || used.historyKey !== historyKey
    || (customersValue !== null && usedCustomers !== null && usedCustomers !== undefined && usedCustomers !== customersValue)
  ));
  const focusDate = result ? (result.days[selectedDate] ? selectedDate : used.selectedDate) : selectedDate;
  const dayStates = result ? used.dates.map((date) => result.days[date]) : [];
  const allFailed = Boolean(result && !running && dayStates.every((day) => day?.status === 'error'));

  // The typical amounts of the restaurant are loaded the first time the dialog opens.
  useEffect(() => {
    if (!recentOpen || !restaurant || ['ready', 'loading'].includes(typical[restaurant]?.status)) return;
    setTypical((previous) => ({ ...previous, [restaurant]: { status: 'loading' } }));
    fetchTypicalUse(restaurant)
      .then((data) => { if (mounted.current) setTypical((previous) => ({ ...previous, [restaurant]: { status: 'ready', amounts: Object.fromEntries((data.items || []).map((row) => [row.ingredient, row.typical_daily_qty])) } })); })
      .catch(() => { if (mounted.current) setTypical((previous) => ({ ...previous, [restaurant]: { status: 'error' } })); });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentOpen, restaurant]);

  const updateHistory = (ingredient, field, value) => {
    if (value !== '' && !(Number(value) >= 0)) return; // 0 or more only
    setHistoryBy((previous) => ({ ...previous, [restaurant]: { ...previous[restaurant], [ingredient]: { ...previous[restaurant]?.[ingredient], [field]: value } } }));
  };
  const clearHistory = () => setHistoryBy((previous) => ({ ...previous, [restaurant]: {} }));

  const typeCustomers = (value) => {
    if (value !== '' && !(Number(value) >= 0)) return;
    setTypedByDate((previous) => ({ ...previous, [selectedDate]: value }));
  };
  const stepCustomers = (delta) => typeCustomers(String(Math.min(MAX_CUSTOMERS, Math.max(0, (customersValue ?? 0) + delta))));
  const useHeroNumber = () => setTypedByDate((previous) => { const next = { ...previous }; delete next[selectedDate]; return next; });

  // Predicts the seven days one after another, the selected day first, so its results show as soon as they are ready.
  const runForecast = async () => {
    if (!canPredict) return;
    runId.current += 1;
    const run = runId.current;
    const current = () => mounted.current && runId.current === run;
    const choices = {
      restaurant, weather, weekKey, dates: weekDates, selectedDate, holidayDate, historyKey, history: payload,
      typed: Object.fromEntries(Object.entries(typedByDate).filter(([date, value]) => date !== selectedDate && weekDates.includes(date) && validQty(value)).map(([date, value]) => [date, Math.round(Number(value))])),
    };
    const order = [selectedDate, ...weekDates.filter((date) => date !== selectedDate)];
    let days = Object.fromEntries(order.map((date) => [date, { status: 'pending', customers: null }]));
    setProgress({ step: 1, total: order.length });
    for (let index = 0; index < order.length; index += 1) {
      const date = order[index];
      if (!current()) return;
      setProgress({ step: index + 1, total: order.length });
      const known = index === 0 ? customersValue : choices.typed[date] ?? null;
      // eslint-disable-next-line no-await-in-loop
      const state = await predictDay(date, choices, known);
      if (!current()) return;
      days = { ...days, [date]: state };
      setResult({ choices, days });
    }
    setProgress(null);
  };

  const retryDay = async (date) => {
    if (!result) return;
    const { choices } = result;
    const known = result.days[date]?.customers ?? null;
    setResult({ ...result, days: { ...result.days, [date]: { status: 'pending', customers: known } } });
    const state = await predictDay(date, choices, known);
    if (!mounted.current) return;
    setResult((latest) => (latest && latest.choices === choices ? { ...latest, days: { ...latest.days, [date]: state } } : latest));
  };

  if (optionsError) {
    return <section className="fc-daily">
      <Note tone="warning">The forecasting model is unavailable: {optionsError}</Note>
      <div className="fc-daily-retry"><button type="button" className="fc-btn is-outline" onClick={onRetryOptions}>Try again</button></div>
    </section>;
  }
  if (!options) {
    return <section className="fc-daily"><div className="fc-loading"><Loader2 size={16} className="fc-spin" aria-hidden="true" /> {optionsLoading ? 'Loading model options\u2026' : 'Model options are not loaded yet.'}</div></section>;
  }

  const metrics = options.metrics;
  const noteText = customers.trim() !== '' && !customersOk ? <span className="is-error">Enter a number from 0 to {MAX_CUSTOMERS.toLocaleString('en-LK')}.</span>
    : heroCustomers?.status === 'loading' && !own ? 'Working out the customer number\u2026'
    : heroCustomers?.status === 'error' && !own ? 'The customer number is not available. Type how many customers you expect.'
    : !own && heroReady ? `From the number above the page, for ${dayLong(selectedDate)} only.`
    : own ? `Your number, for ${dayLong(selectedDate)} only.` : '';
  const focusState = result?.days[focusDate];
  const chosen = used || { restaurant, weather, holidayDate, history: payload };

  return <section className="fc-daily" aria-label="Daily use forecast">
    <div className="fc-dk-bar">
      <div className="fc-dk-group">
        <label className="fc-dk-label" htmlFor="fc-daily-customers">Expected customers</label>
        <div className={`fc-cust${customers.trim() !== '' && !customersOk ? ' is-bad' : ''}`}>
          <button type="button" onClick={() => stepCustomers(-1)} disabled={!customersOk || customersValue <= 0} aria-label="One customer fewer"><Minus size={18} aria-hidden="true" /></button>
          <input id="fc-daily-customers" type="number" inputMode="numeric" min="0" max={MAX_CUSTOMERS} step="1" value={customers} onChange={(event) => typeCustomers(event.target.value)} aria-invalid={customers.trim() !== '' && !customersOk} aria-describedby="fc-daily-customers-note" />
          <button type="button" onClick={() => stepCustomers(1)} disabled={customersValue !== null && customersValue >= MAX_CUSTOMERS} aria-label="One customer more"><Plus size={18} aria-hidden="true" /></button>
        </div>
      </div>
      <div className="fc-dk-group">
        <span className="fc-dk-label" id="fc-buffer-label">Safety buffer</span>
        <div className="fc-buf" role="radiogroup" aria-labelledby="fc-buffer-label">
          {BUFFER_OPTIONS.map((value) => <label key={value} className={`fc-bufopt${bufferPercent === value ? ' is-on' : ''}`}>
            <input type="radio" name="fc-buffer" value={value} checked={bufferPercent === value} onChange={() => setBufferPercent(value)} />
            <span>{value}%</span>
          </label>)}
        </div>
      </div>
      <button type="button" className="fc-btn is-yellow fc-dk-go" onClick={runForecast} disabled={!canPredict}>
        {running ? <><Loader2 size={16} className="fc-spin" aria-hidden="true" /> Predicting{'\u2026'}</> : 'Predict ingredients'}
      </button>
    </div>
    <p id="fc-daily-customers-note" className="fc-dk-note" aria-live="polite">
      {noteText}{showUse && <> <button type="button" className="fc-link" onClick={useHeroNumber}>Use {Number(heroCustomers.value).toLocaleString('en-LK')}</button></>}
      {' '}Using {restaurant || 'no restaurant'} and {weather ? weather.toLowerCase() : 'no'} weather for all seven days{isHoliday ? '; the holiday counts for the selected day only' : ''}.
    </p>

    <div className="fc-wk-head">
      <div>
        <h2 className="fc-h2">Ingredients for the week</h2>
        <p className="fc-lead">Taller bars mean more use. The chosen weather is used for all seven days, so later days are less certain.</p>
      </div>
      <button type="button" className="fc-btn is-outline" onClick={() => setRecentOpen(true)}><History size={17} aria-hidden="true" /> Check recent use{typedCount > 0 ? ` (${typedCount})` : ''}</button>
    </div>

    {running && <p className="fc-dk-status" role="status"><Loader2 size={16} className="fc-spin" aria-hidden="true" /> Predicting day {progress.step} of {progress.total}</p>}
    {stale && !running && <Note tone="warning" role="status">Your choices changed. Predict again.</Note>}

    {!result && !running && <div className="fc-wk-empty">
      <p>Choose your numbers above, then predict. You will see how much of each ingredient the kitchen uses on each of the next seven days.</p>
      <button type="button" className="fc-btn is-yellow" onClick={runForecast} disabled={!canPredict}>Predict ingredients</button>
    </div>}

    {allFailed && <>
      <Note tone="warning" role="alert">The ingredient forecast is not available right now{dayStates[0]?.message ? `: ${dayStates[0].message}` : '.'} The Dish plan and Ingredients needed tabs still work.</Note>
      <div className="fc-daily-retry"><button type="button" className="fc-btn is-outline" onClick={runForecast} disabled={!canPredict}>Try again</button></div>
    </>}

    {result && !allFailed && <>
      <WeekTable result={result} dates={used.dates} focusDate={focusDate} ingredients={ingredients} showAll={showAll} onToggleAll={() => setShowAll((value) => !value)} onRetryDay={retryDay} onSelectDate={onSelectDate} isWide={isWide} />
      {focusState?.status === 'ok' && <ReadyBar day={focusState} focusDate={focusDate} ingredients={ingredients} bufferPercent={bufferPercent} />}
    </>}

    <p className="fc-foot">Random Forest model{metrics ? ` tested on ${count(metrics.testing_rows ?? 0)} rows: R\u00b2 ${Number(metrics.R2).toFixed(3)}, average error ${Number(metrics.MAE).toFixed(2)}` : ''}. Daily figures are estimates, not recorded sales, so real results can differ.</p>

    <details className="fc-how">
      <summary>How this is worked out</summary>
      <ul>
        <li>A Random Forest model predicts the use of each ingredient on one day{metrics ? `. On its test data, R\u00b2 was ${Number(metrics.R2).toFixed(3)} and the average error (MAE) was ${Number(metrics.MAE).toFixed(2)}` : ''}.</li>
        <li>{result ? `Choices used for this prediction: ${chosen.restaurant}, ${String(chosen.weather).toLowerCase()} weather for all seven days, ${chosen.holidayDate ? `holiday or festival on ${dayLong(chosen.holidayDate)} only` : 'no holiday'}, and ${Object.keys(chosen.history).length ? `typed recent use for ${Object.keys(chosen.history).length} ${Object.keys(chosen.history).length === 1 ? 'ingredient' : 'ingredients'}` : 'no typed recent use'}.` : 'The choices used are listed here after the first prediction.'}</li>
        <li>Yesterday&rsquo;s use and the 7-day average matter most, then the number of customers.</li>
        <li>Empty recent-use fields use this restaurant&rsquo;s typical amounts, the average daily use in the model&rsquo;s training period. Amounts you type are used as typed.</li>
        <li>The safety buffer is added after the prediction, and whole items are rounded up.</li>
        {metrics?.warning && <li>{metrics.warning}</li>}
      </ul>
    </details>

    {recentOpen && <RecentUseDialog ingredients={ingredients} restaurant={restaurant} history={history} typical={typical[restaurant]} onChange={updateHistory} onClear={clearHistory} onClose={() => setRecentOpen(false)} />}
  </section>;
}
