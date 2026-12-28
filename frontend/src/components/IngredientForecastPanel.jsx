import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Info, Loader2, Minus, Plus } from 'lucide-react';
import { fetchConsumptionForecast, fetchCustomerSuggestion } from '../services/api.js';

const BUFFER_OPTIONS = [0, 5, 10, 15, 20];
const WHOLE_UNITS = ['piece', 'loaf_450g'];
const MAX_CUSTOMERS = 100000;
const FIRST_ROWS = 12;
const READY_ITEMS = 8;
const METHOD_ORDER = ['Per-customer use', 'Gradient Boosting', 'Random Forest', '7-day average'];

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
const finite = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

// The likely use of one ingredient (before the buffer) as text, e.g. "20 to 31". Whole items: low rounds down, high rounds up.
function rangeText(range, unit) {
  if (!range) return '';
  const low = isWhole(unit) ? Math.floor(range.low + 1e-9) : range.low;
  const high = isWhole(unit) ? Math.ceil(range.high - 1e-9) : range.high;
  return `${numberText(low, unit)} to ${numberText(high, unit)}`;
}

// Test results of the saved files; every part may be missing, and the page then shows less.
function savedResults(metrics) {
  const tested = metrics?.windows?.A?.with_predicted_customers;
  const comparison = metrics?.comparison?.windows ? metrics.comparison : null;
  return {
    tested: tested && finite(tested.r2) && finite(tested.mae) ? tested : null,
    rows: finite(metrics?.testing_rows) ? Number(metrics.testing_rows) : null,
    comparison,
    buffers: Array.isArray(metrics?.buffers) ? metrics.buffers : [],
    targetPercent: finite(metrics?.range?.target_percent) ? Number(metrics.range.target_percent) : null,
  };
}

function Note({ tone = 'info', children, role }) {
  return <div className={`fc-callout is-${tone}`} role={role}><Info size={16} aria-hidden="true" /><span>{children}</span></div>;
}

// One day of the week: customers first (a typed number or the model's suggestion), then the ingredient forecast.
async function predictDay(date, choices, knownCustomers) {
  const isHoliday = choices.holidayDate === date;
  const weather = choices.weekWeather[date];
  let customers = knownCustomers;
  if (customers === null || customers === undefined) {
    try {
      const suggestion = await fetchCustomerSuggestion({ restaurant_name: choices.restaurant, forecast_date: date, weather, is_holiday: isHoliday });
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
      weather,
      is_holiday: isHoliday,
    });
    return {
      status: 'ok',
      customers,
      forecasts: Object.fromEntries(data.forecasts.map((row) => [row.ingredient, row.predicted_qty])),
      // The likely use before the buffer; missing when the saved test results are missing.
      ranges: Object.fromEntries(data.forecasts.filter((row) => finite(row.low_qty) && finite(row.high_qty)).map((row) => [row.ingredient, { low: Number(row.low_qty), high: Number(row.high_qty) }])),
    };
  } catch (reason) {
    return { status: 'error', customers, message: reason.message };
  }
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
function ReadyBar({ day, focusDate, ingredients, bufferPercent, targetPercent }) {
  const [open, setOpen] = useState(false);
  const list = useMemo(() => ingredients
    .map((item) => ({ item, predicted: day.forecasts[item.name] ?? 0 }))
    .filter((row) => row.predicted > 0)
    .map((row) => ({ ...row, prepare: preparedQuantity(row.predicted, row.item.unit, bufferPercent) }))
    .sort((a, b) => b.predicted - a.predicted), [ingredients, day, bufferPercent]);
  const shown = open ? list : list.slice(0, READY_ITEMS);
  const hasRange = shown.some(({ item }) => day.ranges?.[item.name]);
  const timesInTen = targetPercent !== null && targetPercent !== undefined ? Math.round(targetPercent / 10) : null;

  return <section className={`fc-ready${open ? ' is-open' : ''}`} aria-labelledby="fc-ready-title">
    <div className="fc-ready-title">
      <h3 id="fc-ready-title">Get ready for {dayLong(focusDate)}</h3>
      <p>Includes the {bufferPercent}% buffer</p>
      {hasRange && timesInTen !== null && <p className="fc-ready-range">Likely use, {timesInTen} times in 10<span className="fc-sr">. The range under each amount is the use before the buffer.</span></p>}
    </div>
    <ul className="fc-ready-items">
      {shown.map(({ item, predicted, prepare }) => {
        const range = day.ranges?.[item.name];
        return <li key={item.name}>
          <span className="fc-ready-name">{shortName(item.name)}</span>
          <b>{amountText(prepare, item.unit)}</b>
          {range
            ? <small><span className="fc-sr">Likely use before the buffer: </span>{rangeText(range, item.unit)}</small>
            : <small>predicted {amountText(predicted, item.unit)}</small>}
        </li>;
      })}
    </ul>
    {list.length > READY_ITEMS && <button type="button" className="fc-btn is-forest fc-ready-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Show fewer' : `See all ${list.length}`}</button>}
  </section>;
}

/* ------------------------------------------------------ how it is worked out */
const PER_UNIT = { kg: 'kg', litre: 'L', loaf_450g: 'loaf', piece: 'piece' };
const periodText = (iso) => noon(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function MethodsTable({ comparison }) {
  const windows = Object.keys(comparison.windows);
  const methods = METHOD_ORDER.filter((method) => windows.every((key) => finite(comparison.windows[key]?.[method]?.mae)));
  if (!windows.length || !methods.length) return null;
  const lowest = Object.fromEntries(windows.map((key) => [key, Math.min(...methods.map((method) => Number(comparison.windows[key][method].mae)))]));
  return <div className="fc-cmp-wrap">
    <table className="fc-cmp">
      <caption>{comparison.note || 'Average error (MAE). Lower is better.'}</caption>
      <thead>
        <tr>
          <th scope="col">Method</th>
          {windows.map((key) => <th scope="col" key={key}>{comparison.windows[key].from && comparison.windows[key].to ? <>{periodText(comparison.windows[key].from)}<small>to {periodText(comparison.windows[key].to)}</small></> : `Period ${key}`}</th>)}
        </tr>
      </thead>
      <tbody>
        {methods.map((method) => <tr key={method}>
          <th scope="row">{method}</th>
          {windows.map((key) => {
            const value = Number(comparison.windows[key][method].mae);
            return <td key={key} className={value === lowest[key] ? 'is-best' : ''}>{value.toFixed(2)}{value === lowest[key] && <span className="fc-sr"> (lowest)</span>}</td>;
          })}
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function HowItWorked({ saved, metrics, customerError, result, focusDate, ingredients, bufferPercent, restaurant }) {
  const day = result?.days[focusDate];
  let example = null;
  if (day?.status === 'ok' && day.customers >= 100) {
    const amount = (item) => day.forecasts[item.name] ?? 0;
    const pick = ingredients.find((item) => item.name === 'Chicken' && amount(item) > 0) || [...ingredients].sort((a, b) => amount(b) - amount(a))[0];
    if (pick && amount(pick) > 0) example = { item: pick, qty: amount(pick), rate: Number((amount(pick) / day.customers).toPrecision(3)), customers: day.customers };
  }
  const methods = saved.comparison ? METHOD_ORDER.filter((method) => Object.keys(saved.comparison.windows).every((key) => finite(saved.comparison.windows[key]?.[method]?.mae))) : [];
  const confirmed = Boolean(saved.comparison) && methods.includes('Per-customer use') && methods.length > 1
    && Object.keys(saved.comparison.windows).every((key) => methods.every((method) => method === 'Per-customer use' || Number(saved.comparison.windows[key]['Per-customer use'].mae) < Number(saved.comparison.windows[key][method].mae)));
  const warnings = [...new Set([metrics?.warning, saved.comparison?.warning].filter(Boolean))];
  const buffer = saved.buffers.find((row) => Number(row.percent) === bufferPercent);

  return <details className="fc-how">
    <summary>How this is worked out</summary>
    <ol className="fc-how-steps">
      <li>
        <b>Step 1, machine learning.</b> A Ridge Regression model predicts the customers from the restaurant, the weekday, the weather, holiday or festival and the season.{finite(customerError) ? ` On its test days the customer number was off by about ${Number(customerError)}% on average.` : ''} If you type the customers for a day, your number is used for that day.
      </li>
      <li>
        <b>Step 2, calculation.</b> Each amount is the average use per customer of that ingredient at that restaurant, times the customers. This is a calculation, not a model. The weather, holiday and date change the amounts only through the customers.
        {example && <span className="fc-how-eg"> Example: {restaurant} uses about {example.rate} {PER_UNIT[example.item.unit] || 'unit'} of {shortName(example.item.name)} per customer. For {count(example.customers)} customers on {dayLong(focusDate)}: {example.rate} {'\u00d7'} {count(example.customers)} = {amountText(example.qty, example.item.unit)}{example.item.unit === 'piece' ? ' pieces' : ''}.</span>}
      </li>
      <li>
        <b>Step 3, your choice.</b> The safety buffer ({bufferPercent}% now) is added on top of the calculated amount, and whole items are rounded up.{saved.targetPercent !== null ? ' The likely use in the Get ready bar is the use before the buffer.' : ''}
        {buffer && finite(buffer.short_percent) && finite(buffer.left_over_percent) ? ` With a ${bufferPercent}% buffer, an ingredient ran short in about ${Math.round(buffer.short_percent)}% of the test cases, and about ${Math.round(buffer.left_over_percent)}% was left over.` : ''}
      </li>
    </ol>
    {saved.comparison && methods.length > 0 && <>
      <h3 className="fc-how-h">Methods we tested</h3>
      <MethodsTable comparison={saved.comparison} />
      <p className="fc-how-p">
        {confirmed ? 'The per-customer method had the lowest error on this dataset, so the app uses it. ' : ''}Another method may do better on real sales records.
      </p>
    </>}
    {warnings.length > 0 && <ul className="fc-how-warn">{warnings.map((text) => <li key={text}>{text}</li>)}</ul>}
  </details>;
}

/* ------------------------------------------------------------------- panel */
// Restaurant, the weather of each day and holiday come from the page header; the page also loads the options once and hands them down.
// heroCustomers = { status: 'loading' | 'ready' | 'error', value }: the customer number of the selected day from the header.
// weekDates = the seven days of the header's day strip.
export default function IngredientForecastPanel({ selectedDate, onSelectDate, weekDates, isWide, options, optionsError, optionsLoading, onRetryOptions, restaurant, weekWeather, weatherLoading, ownWeather, fallbackWeather, isHoliday, heroCustomers, customerErrorPercent }) {
  const [typedByDate, setTypedByDate] = useState({}); // customers typed for one day each
  const [bufferPercent, setBufferPercent] = useState(10);
  const [result, setResult] = useState(null); // { choices, days: { date: { status, customers, forecasts, ranges } } }
  const [progress, setProgress] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const runId = useRef(0);
  const mounted = useRef(true);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Typed customer numbers belong to one restaurant.
  useEffect(() => { setTypedByDate({}); }, [restaurant]);

  const ingredients = options?.ingredients ?? [];

  const heroReady = heroCustomers?.status === 'ready';
  const own = Object.prototype.hasOwnProperty.call(typedByDate, selectedDate);
  const customers = own ? typedByDate[selectedDate] : heroReady ? String(heroCustomers.value) : '';
  const customersOk = customers.trim() !== '' && Number.isFinite(Number(customers)) && Number(customers) >= 0 && Number(customers) <= MAX_CUSTOMERS;
  const customersValue = customersOk ? Math.round(Number(customers)) : null;
  const running = progress !== null;
  const canPredict = Boolean(restaurant) && customersOk && !running && !weatherLoading && weekDates.length > 0;
  const showUse = heroReady && own && String(heroCustomers.value) !== typedByDate[selectedDate];

  const weekKey = weekDates.join(',');
  const skyKey = weekDates.map((date) => weekWeather[date]).join(',');
  const holidayDate = isHoliday ? selectedDate : null;
  const used = result?.choices;
  const usedCustomers = result?.days[selectedDate]?.customers;
  const stale = Boolean(result && used && (
    used.restaurant !== restaurant || used.skyKey !== skyKey || used.weekKey !== weekKey || used.holidayDate !== holidayDate
    || (customersValue !== null && usedCustomers !== null && usedCustomers !== undefined && usedCustomers !== customersValue)
  ));
  const focusDate = result ? (result.days[selectedDate] ? selectedDate : used.selectedDate) : selectedDate;
  const dayStates = result ? used.dates.map((date) => result.days[date]) : [];
  const allFailed = Boolean(result && !running && dayStates.every((day) => day?.status === 'error'));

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
      restaurant, weekWeather, skyKey, weekKey, dates: weekDates, selectedDate, holidayDate, typedSelected: own,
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
  const saved = savedResults(metrics);
  const bufferInfo = saved.buffers.find((row) => Number(row.percent) === bufferPercent);
  const bufferText = bufferInfo && finite(bufferInfo.short_percent) && finite(bufferInfo.left_over_percent)
    ? `With a ${bufferPercent}% buffer, an ingredient ran short in about ${Math.round(bufferInfo.short_percent)}% of the test cases, and about ${Math.round(bufferInfo.left_over_percent)}% was left over.`
    : '';
  const typedDate = used ? (used.typedSelected ? used.selectedDate : null) : own ? selectedDate : null;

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
    {bufferText && <p className="fc-dk-buffer" aria-live="polite">{bufferText}</p>}
    <p id="fc-daily-customers-note" className="fc-dk-note" aria-live="polite">
      {noteText}{showUse && <> <button type="button" className="fc-link" onClick={useHeroNumber}>Use {Number(heroCustomers.value).toLocaleString('en-LK')}</button></>}
      {' '}Using {restaurant || 'no restaurant'} and {ownWeather ? `${ownWeather.toLowerCase()} weather for all seven days` : `the weather shown on each day above (${fallbackWeather} where there is no forecast)`}{isHoliday ? '; the holiday counts for the selected day only' : ''}.
    </p>

    <div className="fc-wk-head">
      <div>
        <h2 className="fc-h2">Ingredients for the week</h2>
        <p className="fc-lead">Machine learning (Ridge Regression) predicts the customers. Each amount is the average use per customer times those customers.{typedDate ? ` You typed the customers for ${dayLong(typedDate)}.` : ''}</p>
      </div>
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
      {focusState?.status === 'ok' && <ReadyBar day={focusState} focusDate={focusDate} ingredients={ingredients} bufferPercent={bufferPercent} targetPercent={saved.targetPercent} />}
    </>}

    <p className="fc-foot">{saved.tested && saved.rows !== null ? `Tested on ${count(saved.rows)} rows with predicted customers: R\u00b2 ${Number(saved.tested.r2).toFixed(3)}, average error ${Number(saved.tested.mae).toFixed(2)}. ` : ''}Daily figures are estimates, not recorded sales, so real results can differ.</p>

    <HowItWorked saved={saved} metrics={metrics} customerError={customerErrorPercent} result={result} focusDate={focusDate} ingredients={ingredients} bufferPercent={bufferPercent} restaurant={used?.restaurant || restaurant} />
  </section>;
}
