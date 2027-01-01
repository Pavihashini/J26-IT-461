import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, Info, Loader2, Printer, Search } from 'lucide-react';
import { isoDaysFromNow } from '../data/mockData.js';
import { fetchCustomerSuggestion, fetchForecastOptions, fetchStockPlan } from '../services/api.js';
import { blockedByExpiry, cookDigest, dishesByExpiry, friendlyName, ownDishPlan, plannerStock, purchasePrices, unusedExpiring } from '../data/plannerStock.js';
import { csvBlob, csvFileName, fieldUnit, longDate, perUnit, priceSource, quantity, rupees, shoppingCsv, shoppingList, unitPrice, unitWord, unpricedText, wholeAmount } from '../data/shoppingList.js';
import { MARKET_PRICES } from '../data/marketPrices.js';
import { DateNote, HolidayNote, WeatherNote } from './AutoNotes.jsx';
import { useHoliday, useWeather } from '../hooks/useAutoDay.js';


// Friendly names and units are for the screen only; the API always gets the original ingredient names.
const buyText = (name, amount, unit) => `${friendlyName(name)} ${quantity(amount)} ${unitWord(unit, amount)}`.trim();
const MAX_CUSTOMERS = 100000;
const BUY_STEP = 8;
const BLOCKED_STEP = 5;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ASK_DELAY = 300;
const BUFFER_OPTIONS = [0, 5, 10, 15, 20];
const stockNumber = (amount) => Number(amount).toLocaleString('en-LK', { maximumFractionDigits: 3 });
const stockText = (amount, unit) => `${stockNumber(amount)} ${unitWord(unit, amount)}`;
const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const itemStockText = (item) => `${stockNumber(item.stock)} ${item.unit === 'unit' ? 'pcs' : item.unit}`;

const dateText = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
function planDateLine(iso) {
  const when = iso === isoDaysFromNow(0) ? 'today, ' : iso === isoDaysFromNow(1) ? 'tomorrow, ' : '';
  return `Plan for ${when}${dateText(iso)}.`;
}

function Note({ tone = 'info', children }) {
  return <div className={`iv-callout is-${tone}`}><Info size={16} aria-hidden="true" /><span>{children}</span></div>;
}

// All planner state lives here (the page owns it) so the hero, the ingredient list and the card agree and nothing is lost when switching tabs.
// inventory = { items, error, dishes, dishesLoading, dishesError }: the inventory items and the restaurant's own dishes the page
// already loaded (dishes: [{ name, needs }], the same ones as on the Cook a dish tab). They are only read, never changed.
export function usePlanner(selectedDate, enabled, setSelectedDate, inventory = {}) {
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [restaurant, setRestaurant] = useState('');
  const holiday = useHoliday(); // the user's choice for a day, else the calendar
  const isHoliday = holiday.isHoliday(selectedDate);
  const setIsHoliday = (value) => holiday.choose(selectedDate, value);
  const [buffer, setBuffer] = useState(10);
  const [customers, setCustomers] = useState('');
  const [customerMode, setCustomerMode] = useState('auto');
  const [suggestion, setSuggestion] = useState({ status: 'idle' });
  const [view, setView] = useState('cook');
  const [showAllBuy, setShowAllBuy] = useState(false);
  const [typed, setTyped] = useState({}); // amounts the user typed; '' means the user emptied the field (counts as 0)
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(false);
  const running = useRef(false);
  const mounted = useRef(true);
  const modeRef = useRef('auto');
  modeRef.current = customerMode;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const loadOptions = useCallback(() => {
    setOptionsError('');
    setOptionsLoading(true);
    fetchForecastOptions()
      .then((data) => {
        if (!mounted.current) return;
        setOptions(data);
        setRestaurant((current) => current || data.restaurants[0] || '');
      })
      .catch((reason) => { if (mounted.current) setOptionsError(reason.message); })
      .finally(() => { if (mounted.current) setOptionsLoading(false); });
  }, []);

  // The options are loaded once, the first time the tab is opened.
  useEffect(() => {
    if (enabled && !started.current) {
      started.current = true;
      loadOptions();
    }
  }, [enabled, loadOptions]);

  // Usable stock from the inventory for the planned day (not expired, not expiring before that day).
  const inventoryItems = inventory.items ?? null;
  const fromStock = useMemo(() => (options && inventoryItems ? plannerStock(options.ingredients, inventoryItems, ISO_DATE.test(selectedDate || '') ? selectedDate : '') : null), [options, inventoryItems, selectedDate]);
  const stockError = !inventoryItems && Boolean(inventory.error);
  const stock = useMemo(() => {
    const amounts = {};
    if (fromStock) Object.entries(fromStock.amounts).forEach(([name, info]) => { amounts[name] = String(info.amount); });
    return { ...amounts, ...typed };
  }, [fromStock, typed]);
  // What the restaurant's own dishes can be cooked with (read only). Every inventory item counts here, and a typed amount replaces its stock.
  const { dishes: ownDishes = null, dishesLoading = false, dishesError = '' } = inventory;
  const cookProblem = !inventoryItems ? 'Your stock could not be read, so the dishes cannot be checked.' : dishesError ? `Could not load your dishes: ${dishesError}` : !ownDishes?.length ? 'No dishes are set up yet. Add them first, then update the plan.' : '';
  const cook = useMemo(() => (options && !cookProblem && ISO_DATE.test(selectedDate || '') ? ownDishPlan(ownDishes, inventoryItems, selectedDate, options.ingredients, typed) : null), [options, cookProblem, ownDishes, inventoryItems, selectedDate, typed]);
  // Price per planner unit: your last purchase price, else the guide price. Saved with the plan so the costs match it.
  const prices = useMemo(() => (options ? purchasePrices(options.ingredients, inventoryItems ?? [], MARKET_PRICES) : {}), [options, inventoryItems]);
  const stockPayload = useMemo(() => {
    const payload = {};
    Object.entries(stock).forEach(([name, value]) => {
      if (value !== '' && Number(value) > 0) payload[name] = Number(value);
    });
    return payload;
  }, [stock]);
  const customersOk = /^\d+$/.test(customers.trim()) && Number(customers) <= MAX_CUSTOMERS;
  const validDate = ISO_DATE.test(selectedDate || '');
  // The weather of the planned day: the user's own choice, else the live forecast.
  const fallbackWeather = options?.weather?.includes('Sunny') ? 'Sunny' : options?.weather?.[0] || '';
  const sky = useWeather(restaurant, enabled && Boolean(options), fallbackWeather);
  const weather = sky.weatherFor(selectedDate);
  const weatherLoading = sky.sourceFor(selectedDate) === 'loading';
  const waiting = customerMode === 'auto' && suggestion.status === 'loading';
  const canRun = Boolean(restaurant) && customersOk && validDate && !waiting && !weatherLoading && !dishesLoading;

  // Asks the customer model for the chosen restaurant, date, weather and holiday. Late answers from older choices are ignored.
  useEffect(() => {
    if (!enabled || !options || !restaurant || !validDate) return undefined;
    let stale = false;
    setSuggestion({ status: 'loading' });
    if (weatherLoading) return undefined;
    const timer = setTimeout(() => {
      fetchCustomerSuggestion({ restaurant_name: restaurant, forecast_date: selectedDate, weather, is_holiday: isHoliday })
        .then((data) => {
          if (stale || !mounted.current) return;
          setSuggestion({ status: 'ready', value: data.customers, errorPercent: data.average_error_percent, date: selectedDate });
          if (modeRef.current === 'auto') setCustomers(String(data.customers));
        })
        .catch(() => {
          if (stale || !mounted.current) return;
          setSuggestion({ status: 'error' });
          if (modeRef.current === 'auto') setCustomers('');
        });
    }, ASK_DELAY);
    return () => { stale = true; clearTimeout(timer); };
  }, [enabled, options, restaurant, selectedDate, weather, weatherLoading, isHoliday, validDate]);
  const keyOf = (payloadStock, name, holiday, people, sky, soon, extra) => JSON.stringify({ restaurant: name, holiday, people, sky, soon, buffer: extra, stock: Object.keys(payloadStock).sort().map((key) => [key, payloadStock[key]]) });
  const currentKey = keyOf(stockPayload, restaurant, isHoliday, customersOk ? Number(customers) : customers, weather, cookDigest(cook), buffer);
  const changed = Boolean(result) && (result.key !== currentKey || result.date !== selectedDate);

  const update = async () => {
    if (running.current || !canRun) return false;
    running.current = true;
    setLoading(true);
    setError('');
    const key = currentKey;
    const used = { buffer, cook, cookProblem, prices, restaurant, customers: Number(customers), weather, holiday: isHoliday, autoCustomers: customerMode === 'auto', customerError: suggestion.errorPercent ?? null };
    try {
      const body = { restaurant_name: restaurant, forecast_date: selectedDate, estimated_customers: used.customers, is_holiday: isHoliday, safety_buffer_percent: buffer, stock: stockPayload };
      if (weather) body.weather = weather;
      const plan = await fetchStockPlan(body);
      if (mounted.current) setResult({ purchases: plan.purchases || [], date: selectedDate, key, ...used });
      return true;
    } catch (reason) {
      if (mounted.current) setError(reason.message);
      return false;
    } finally {
      running.current = false;
      if (mounted.current) setLoading(false);
    }
  };

  const typeCustomers = (value) => { setCustomerMode('own'); setCustomers(value); };
  const usePrediction = () => { if (suggestion.status === 'ready') { setCustomerMode('auto'); setCustomers(String(suggestion.value)); } };
  const setDate = (value) => { if (setSelectedDate && ISO_DATE.test(value) && value >= isoDaysFromNow(0)) setSelectedDate(value); };
  const setAmount = (name, value) => setTyped((previous) => ({ ...previous, [name]: value }));
  const useMyStock = () => setTyped({});
  const clearAll = () => setTyped(Object.fromEntries((options?.ingredients ?? []).map((item) => [item.name, ''])));
  const hasTyped = Object.keys(typed).length > 0;
  const hasAmounts = Object.values(stock).some((value) => value !== '');
  return { options, optionsError, optionsLoading, loadOptions, restaurant, setRestaurant, isHoliday, setIsHoliday, holiday, buffer, setBuffer, customers, setCustomers: typeCustomers, customerMode, suggestion, usePrediction, customersOk, date: selectedDate, setDate, validDate, weather, setWeather: sky.choose, sky, weatherLoading, canRun, view, setView, showAllBuy, toggleAllBuy: () => setShowAllBuy((open) => !open), stock, typed, fromStock, stockError, setAmount, useMyStock, clearAll, hasTyped, hasAmounts, query, setQuery, result, loading, error, changed, update };
}

/* ------------------------------------------------------------------ hero */
export function PlanHero({ planner, onUpdate }) {
  const { options, optionsError, optionsLoading, result } = planner;
  const dishCount = result?.cook ? result.cook.dishes.filter((dish) => dish.max_portions > 0).length : 0;
  return <div className="iv-planhero">
    {result?.cook ? <div className="iv-planhero-main">
      <p className="iv-plan-big">{dishCount} {dishCount === 1 ? 'dish' : 'dishes'}</p>
      <div className="iv-planhero-text"><h1>fit what you have left</h1><p>{planDateLine(result.date)}</p></div>
    </div> : <div className="iv-planhero-main is-start">
      <div className="iv-planhero-text"><h1 className="iv-plan-title">What can you cook?</h1><p>Type what is left in the kitchen, then update the plan.</p></div>
    </div>}
    {options && <div className="iv-plan-controls">
      <label className="iv-plan-select">
        <span>Restaurant</span>
        <select value={planner.restaurant} onChange={(event) => planner.setRestaurant(event.target.value)}>{options.restaurants.map((name) => <option key={name} value={name}>{name}</option>)}</select>
        <ChevronDown size={20} aria-hidden="true" />
      </label>
      <label className="iv-plan-holiday"><input type="checkbox" checked={planner.isHoliday} onChange={(event) => planner.setIsHoliday(event.target.checked)} /><span>Holiday or festival</span></label>
      <button type="button" className="iv-btn is-yellow iv-plan-go" onClick={onUpdate} disabled={planner.loading || !planner.canRun}>{planner.loading ? 'Updating…' : 'Update plan'}</button>
    </div>}
    {options && <p className="iv-plan-note" aria-live="polite"><HolidayNote holiday={planner.holiday} date={planner.date} linkClass="iv-plan-note-link" /></p>}
    {!options && optionsLoading && !optionsError && <p className="iv-plan-wait" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> Loading ingredients…</p>}
  </div>;
}

/* ---------------------------------------------------- expected customers note */
function CustomersNote({ planner }) {
  const { customers, customersOk, customerMode, suggestion } = planner;
  const auto = customerMode === 'auto';
  const failText = 'Could not predict. Type how many customers you expect.';
  const invalidText = `Enter a whole number from 0 to ${MAX_CUSTOMERS}.`;
  const ready = suggestion.status === 'ready';
  const use = !auto && ready && <button type="button" className="iv-link iv-day-use" onClick={planner.usePrediction}>Use prediction</button>;
  let body;
  if (!customersOk && customers.trim() !== '') body = <span className="iv-day-err" role="alert">{invalidText}</span>;
  else if (auto && suggestion.status === 'loading') body = <span className="iv-day-hint" role="status">Predicting…</span>;
  else if (suggestion.status === 'error') body = <span className={customersOk ? 'iv-day-hint' : 'iv-day-err'}>{failText}</span>;
  else if (!customersOk) body = <span className="iv-day-err" role="alert">{invalidText}{ready && !auto ? ` Model says ${suggestion.value}.` : ''}</span>;
  else if (auto && ready) body = <span className="iv-day-hint">Predicted by the model for {dateText(suggestion.date)}.</span>;
  else if (!auto && ready) body = <span className="iv-day-hint">Your number. Model says {suggestion.value}.</span>;
  else if (!auto) body = <span className="iv-day-hint">Your number.</span>;
  return <p id="iv-plan-customers-note" className="iv-day-note" aria-live="polite">{body}{use && <> {use}</>}</p>;
}

/* ---------------------------------------------------------- safety buffer */
// The sentence is the saved test result of the chosen buffer; nothing is shown when those numbers are missing.
function BufferField({ planner }) {
  const { buffer, setBuffer, options } = planner;
  const saved = options.metrics?.buffers?.find?.((row) => Number(row.percent) === buffer);
  const known = Number.isFinite(saved?.short_percent) && Number.isFinite(saved?.left_over_percent);
  return <div className="iv-day-buffer">
    <span className="iv-day-label" id="iv-plan-buffer-label">Safety buffer</span>
    <div className="iv-buf" role="radiogroup" aria-labelledby="iv-plan-buffer-label">
      {BUFFER_OPTIONS.map((value) => <label key={value} className={buffer === value ? 'is-on' : undefined}>
        <input type="radio" name="iv-plan-buffer" value={value} checked={buffer === value} onChange={() => setBuffer(value)} />
        <span>{value}%</span>
      </label>)}
    </div>
    {known && <p className="iv-day-note iv-day-hint" aria-live="polite">With a {buffer}% buffer, an ingredient ran short in about {Math.round(saved.short_percent)}% of the test cases, and about {Math.round(saved.left_over_percent)}% was left over.</p>}
  </div>;
}

/* ------------------------------------------------------------------ card */
const nextDay = (iso) => { const day = new Date(`${iso}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1); return day.toISOString().slice(0, 10); };
// The planned day and the day after are red, later days are dark yellow.
const expiryTone = (iso, planned) => (iso === planned || iso === nextDay(planned) ? 'is-red' : 'is-amber');

function Expires({ iso, planned }) {
  return <b className={`iv-exp ${expiryTone(iso, planned)}`}>{shortDate(iso)}</b>;
}

function CanRow({ dish, top, soon, planned }) {
  const shown = soon ? soon.slice(0, 2) : [];
  return <li className="iv-can-row">
    <div className="iv-can-name">
      <strong>{dish.dish}</strong>
      {shown.map((entry) => <small key={entry.ingredient} className="iv-can-soon">{friendlyName(entry.ingredient)}, expires <Expires iso={entry.expiry} planned={planned} />, uses up to {stockText(entry.amount, entry.unit)}</small>)}
      {soon && soon.length > 2 && <small className="iv-can-soon">and {soon.length - 2} more</small>}
    </div>
    <span className="iv-can-bar" aria-hidden="true"><i style={{ width: `${top > 0 ? Math.max(4, (dish.max_portions / top) * 100) : 0}%` }} /></span>
    <span className="iv-can-num">{dish.max_portions}<span className="iv-sr"> portions</span></span>
  </li>;
}

function CookView({ planner }) {
  const { result } = planner;
  const [showAllBlocked, setShowAllBlocked] = useState(false);
  if (!result.cook) return <><h2 className="iv-plan-h">You can cook</h2><p className="iv-plan-none">{result.cookProblem}</p></>;
  const { dishes, expiring } = result.cook;
  const { first, rest } = dishesByExpiry(dishes, expiring);
  const cookableCount = first.length + rest.length;
  const blocked = blockedByExpiry(dishes, expiring);
  const left = unusedExpiring(dishes, expiring);
  const top = [...first.map((entry) => entry.dish), ...rest].reduce((max, dish) => Math.max(max, dish.max_portions), 0);
  const shownBlocked = showAllBlocked ? blocked : blocked.slice(0, BLOCKED_STEP);
  const planned = result.date;
  return <>
    {first.length > 0 ? <>
      <h2 className="iv-plan-h">Cook these first</h2>
      <p className="iv-plan-sub">They use stock that expires soon.</p>
      <ul className="iv-can-list">{first.map((entry) => <CanRow key={entry.dish.dish} dish={entry.dish} top={top} soon={entry.soon} planned={planned} />)}</ul>
      {rest.length > 0 && <>
        <h2 className="iv-plan-h iv-plan-h2">You can also cook</h2>
        <p className="iv-plan-sub">Most portions first.</p>
        <ul className="iv-can-list">{rest.map((dish) => <CanRow key={dish.dish} dish={dish} top={top} planned={planned} />)}</ul>
      </>}
    </> : <>
      <h2 className="iv-plan-h">You can cook</h2>
      <p className="iv-plan-sub">Most portions first.</p>
      {cookableCount === 0 ? <p className="iv-plan-none">Your stock is not enough for one portion of any dish.</p> : <ul className="iv-can-list">
        {rest.map((dish) => <CanRow key={dish.dish} dish={dish} top={top} planned={planned} />)}
      </ul>}
    </>}
    {cookableCount > 1 && <p className="iv-can-share">Dishes share the same stock, so you may not be able to cook all of them.</p>}
    {blocked.length > 0 && <section className="iv-buy">
      <h3>Buy to add these</h3>
      <p>Amounts cover 10 portions of each dish.</p>
      <ul>{shownBlocked.map(({ dish, soon }) => <li key={dish.dish}>
        <strong>{dish.dish}</strong>
        <span>{dish.to_buy.map((item) => buyText(item.ingredient, item.quantity, item.unit)).join(', ')}</span>
        {soon.length > 0 && <span className="iv-buy-soon">Uses {soon.slice(0, 2).map((entry, index) => <React.Fragment key={entry.ingredient}>{index > 0 && '; '}{friendlyName(entry.ingredient)}, expires <Expires iso={entry.expiry} planned={planned} /></React.Fragment>)}{soon.length > 2 ? ` and ${soon.length - 2} more` : ''}</span>}
      </li>)}</ul>
      {blocked.length > BLOCKED_STEP && <button type="button" className="iv-btn is-outline iv-risk-more iv-buy-more" aria-expanded={showAllBlocked} onClick={() => setShowAllBlocked((open) => !open)}>{showAllBlocked ? 'See fewer' : `See all ${blocked.length}`}</button>}
    </section>}
    {left.length > 0 && <section className="iv-also">
      <h3>Also expiring soon</h3>
      <ul>{left.slice(0, 5).map((entry) => <li key={entry.ingredient}>{friendlyName(entry.ingredient)} {stockText(entry.amount, entry.unit)}, expires <Expires iso={entry.soonest} planned={planned} /></li>)}</ul>
      {left.length > 5 && <p>and {left.length - 5} more</p>}
      <p className="iv-also-note">No dish you can cook now uses it.</p>
    </section>}
  </>;
}

// The hidden block that is printed. It is only shown while this list is being printed (see the print rules in the CSS).
function PrintList({ list, printedRef, logoRef }) {
  const { rows } = list;
  const line = (row, index) => <tr key={row.ingredient} className={`iv-pr-row${index % 2 ? ' is-alt' : ''}`}>
    <td className="iv-pr-box"><span className="iv-pr-square" /></td>
    <td>{row.name}</td>
    <td className="iv-pr-buy">{quantity(row.amount)} {row.unitText}</td>
    <td className="iv-pr-cost">{row.cost === null ? 'No price' : wholeAmount(row.cost)}</td>
  </tr>;
  const gap = <tr className="iv-pr-gap" aria-hidden="true"><td colSpan={4} /></tr>;
  return createPortal(<div className={`iv-print-host${rows.length > 29 ? ' is-tight' : ''}`}>
    <div className="iv-pr-head">
      <div>
        <h1>{list.restaurant}</h1>
        <p>{longDate(list.date)}</p>
      </div>
      <div className="iv-pr-brand"><img ref={logoRef} src="/smartplate-logo.svg" alt="" /><span>SmartPlate</span></div>
    </div>
    <table>
      <thead>
        <tr><th className="iv-pr-box" scope="col" aria-label="Bought" /><th scope="col">Item</th><th className="iv-pr-buy" scope="col">Buy</th><th className="iv-pr-cost" scope="col">Rs.</th></tr>
        {gap}
      </thead>
      <tbody>{rows.slice(0, -1).map(line)}</tbody>
      {/* The last item and the total are one block, so a page never starts with the total alone. */}
      <tbody className="iv-pr-end">
        {line(rows[rows.length - 1], rows.length - 1)}
        {gap}
        <tr className="iv-pr-total"><th scope="row" colSpan={2}>Total, about</th><td colSpan={2}>{list.priced > 0 ? rupees(list.total) : 'No price'}</td></tr>
      </tbody>
    </table>
    {list.unpriced > 0 && <p className="iv-pr-note">{unpricedText(list.unpriced)}</p>}
    <p className="iv-pr-date">Printed <span ref={printedRef} /></p>
  </div>, document.body);
}

// The logo and the fonts of the printout, so they are there when the print window opens. It never waits long or fails.
function printAssetsReady(logo) {
  const fonts = ['700 26pt "Bricolage Grotesque"', '400 11pt "Hanken Grotesk"', '700 11pt "Hanken Grotesk"'];
  const loading = Promise.allSettled([...fonts.map((font) => document.fonts?.load(font)), logo?.decode?.()]);
  return Promise.race([loading, new Promise((resolve) => setTimeout(resolve, 2000))]);
}

// What the trained model expects the kitchen to need, minus what is in stock. Everything comes from the saved plan.
function BuyView({ planner }) {
  const { result, options, showAllBuy, toggleAllBuy, changed } = planner;
  // One list for the screen, the print and the file. It always has every item.
  const list = useMemo(() => shoppingList(result), [result]);
  const { rows } = list;
  const shown = showAllBuy ? rows : rows.slice(0, BUY_STEP);
  const allShown = rows.length <= BUY_STEP || showAllBuy;
  const parts = [list.own > 0 && `${rupees(list.own)} from your own prices`, list.guide > 0 && `${rupees(list.guide)} from guide prices`].filter(Boolean).join(', ');
  const when = result.date === isoDaysFromNow(0) ? 'today' : result.date === isoDaysFromNow(1) ? 'tomorrow' : dateText(result.date);
  const customerPercent = result.customerError !== null && Number.isFinite(Number(result.customerError)) ? Math.round(Number(result.customerError)) : null;
  const savedR2 = options.metrics?.windows?.A?.with_predicted_customers?.r2;
  const r2 = Number(savedR2);
  const score = savedR2 !== undefined && savedR2 !== null && Number.isFinite(r2) ? ` and scored R² ${r2.toFixed(2)}` : '';
  const printedRef = useRef(null);
  const logoRef = useRef(null);
  const preparing = useRef(false);
  const [downloaded, setDownloaded] = useState(false);
  useEffect(() => { setDownloaded(false); }, [result]);
  useEffect(() => {
    if (!downloaded) return undefined;
    const timer = setTimeout(() => setDownloaded(false), 6000);
    return () => clearTimeout(timer);
  }, [downloaded]);
  // The print rules only apply while the html element has this class. It is removed afterwards, also when printing is cancelled.
  useEffect(() => () => document.documentElement.classList.remove('is-printing-list'), []);

  const printList = async () => {
    if (changed || rows.length === 0 || preparing.current) return;
    preparing.current = true;
    await printAssetsReady(logoRef.current);
    preparing.current = false;
    if (!printedRef.current) return; // the list was closed while the logo and fonts were loading
    printedRef.current.textContent = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const page = document.documentElement;
    const finish = () => { page.classList.remove('is-printing-list'); window.removeEventListener('afterprint', finish); };
    page.classList.add('is-printing-list');
    window.addEventListener('afterprint', finish);
    window.print();
  };
  const downloadList = () => {
    if (changed || rows.length === 0) return;
    const url = URL.createObjectURL(csvBlob(shoppingCsv(list)));
    const link = document.createElement('a');
    link.href = url;
    link.download = csvFileName(list);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDownloaded(true);
  };
  return <>
    <div className="iv-ml-head">
      <h2 className="iv-plan-h">Buy for {when}</h2>
      <span className="iv-pill is-low">Customer-based forecast</span>
    </div>
    <p className="iv-plan-sub">Predicted for {result.restaurant}: {list.summary}.</p>
    <p className="iv-plan-sub">{list.bufferLine}</p>
    {rows.length > 0 && <div className="iv-ml-total">
      <div className="iv-ml-total-main"><strong>Total to spend</strong>{list.priced > 0 ? <b>about {rupees(list.total)}</b> : <b className="iv-ml-none">No prices</b>}</div>
      {parts && <p>{parts}.</p>}
      {list.unpriced > 0 && <p>{unpricedText(list.unpriced)}</p>}
    </div>}
    {rows.length > 0 && <div className="iv-list-actions">
      <div className="iv-list-buttons">
        <button type="button" className="iv-btn is-outline" onClick={printList} disabled={changed}><Printer size={18} aria-hidden="true" />Print list</button>
        <button type="button" className="iv-btn is-outline" onClick={downloadList} disabled={changed}><Download size={18} aria-hidden="true" />Download</button>
      </div>
      {changed && <p className="iv-list-hint">Update the plan first.</p>}
      <p className="iv-list-done" role="status">{downloaded ? 'Shopping list downloaded.' : ''}</p>
    </div>}
    {rows.length > 0 && <PrintList list={list} printedRef={printedRef} logoRef={logoRef} />}
    {rows.length === 0 ? <p className="iv-plan-none">You have enough of everything the model expects you to need.</p> : <ul className="iv-ml-list">
      {shown.map((item) => {
        const unit = (amount) => unitWord(item.unit, amount);
        const need = item.inStock + item.amount;
        return <li key={item.ingredient}>
          <div>
            <strong>{item.name}</strong>
            <span>Need about {quantity(need)} {unit(need)}, have {item.inStock > 0 ? `${quantity(item.inStock)} ${unit(item.inStock)}` : 'none'}</span>
            {item.price !== null && <span className="iv-ml-price">{unitPrice(item.price)} per {perUnit(item.unit)}, {priceSource[item.source]}</span>}
          </div>
          <div className="iv-ml-right">
            <b>Buy {quantity(item.amount)} {item.unitText}</b>
            {item.cost !== null ? <b className="iv-ml-cost">{rupees(item.cost)}</b> : <b className="iv-ml-cost is-none">No price</b>}
          </div>
        </li>;
      })}
      {allShown && list.priced > 0 && <li className="iv-ml-sum"><div><strong>Total</strong></div><div className="iv-ml-right"><b className="iv-ml-cost">{rupees(list.total)}</b></div></li>}
    </ul>}
    {rows.length > BUY_STEP && <button type="button" className="iv-btn is-outline iv-risk-more" aria-expanded={showAllBuy} onClick={toggleAllBuy}>{showAllBuy ? 'See fewer' : `See all ${rows.length}`}</button>}
    <div className="iv-sure">
      <strong>How sure is this?</strong>
      <p>The forecast is based on Kalpana's Hotel menu data. Daily figures are estimates, not recorded sales. It was tested on these estimates{score}. Real results can be different.</p>
      <p>Costs use your last purchase price when there is one, and guide prices from October 2026 for the rest. Ask your supplier for the real price.</p>
      {result.autoCustomers && <p>The customer number comes from a Ridge Regression model.{customerPercent !== null ? ` On test days it was wrong by about ${customerPercent}% on average, using the same estimates.` : ' It was tested on the same estimates.'}</p>}
    </div>
  </>;
}

function PlanCard({ planner, inline }) {
  const { result, error, changed, view, setView } = planner;
  return <div id={inline ? 'iv-plan-card' : undefined} className={`iv-card${inline ? ' is-inline' : ''}`} aria-live="polite">
    {error && <div className="iv-plan-alert"><Note tone="error">{error}</Note></div>}
    {changed && <div className="iv-plan-alert"><Note tone="warning">You changed something. Update the plan to refresh this.</Note></div>}
    {!result ? <div className="iv-plan-empty">
      <h2>Your plan will show here</h2>
      <p>Type the amounts left in the kitchen, then press “Update plan” to see what you can cook and what to buy.</p>
    </div> : <>
      <div className="iv-plan-switch" role="group" aria-label="Plan view">
        <button type="button" className={`iv-filter${view === 'cook' ? ' is-active' : ''}`} aria-pressed={view === 'cook'} onClick={() => setView('cook')}>What to cook</button>
        <button type="button" className={`iv-filter${view === 'buy' ? ' is-active' : ''}`} aria-pressed={view === 'buy'} onClick={() => setView('buy')}>What to buy <b>{result.purchases.length}</b></button>
      </div>
      {view === 'buy' ? <BuyView planner={planner} /> : <CookView planner={planner} />}
    </>}
  </div>;
}

/* ------------------------------------------------------------ the tab body */
export default function StockPlannerPanel({ planner, active, isWide, onUpdate }) {
  const { options, optionsError, optionsLoading, query, stock, typed, fromStock, stockError } = planner;
  const [showDetails, setShowDetails] = useState(false);

  const rows = useMemo(() => (options ? options.ingredients.map((item) => ({ ...item, label: friendlyName(item.name) })).sort((a, b) => a.label.localeCompare(b.label)) : []), [options]);
  const needle = query.trim().toLowerCase();
  const shown = needle ? rows.filter((row) => row.label.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle)) : rows;

  const onKeyDown = (event) => {
    if (event.key === '-' || event.key === 'e' || event.key === 'E') event.preventDefault();
    if (event.key === 'Enter') { event.preventDefault(); onUpdate(); }
  };
  const onCustomersKey = (event) => {
    if (['-', '+', 'e', 'E', '.', ','].includes(event.key)) event.preventDefault();
    if (event.key === 'Enter') { event.preventDefault(); onUpdate(); }
  };
  const onAmount = (name) => (event) => {
    const value = event.target.value;
    planner.setAmount(name, value.startsWith('-') ? value.replace(/^-+/, '') : value);
  };

  return <>
    <div className="iv-content is-risk" role="tabpanel" id="iv-panel-plan" aria-labelledby="iv-tab-plan" hidden={!active}>
      {optionsError && <div className="iv-plan-fail">
        <Note tone="warning">The planning service is unavailable: {optionsError}</Note>
        <button type="button" className="iv-btn is-outline" onClick={planner.loadOptions} disabled={optionsLoading}>Try again</button>
      </div>}
      {!optionsError && !options && <p className="iv-plan-wait is-dark" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> Loading ingredients…</p>}
      {options && <>
        <section className="iv-plan-day" aria-labelledby="iv-day-h">
          <h2 id="iv-day-h">About the day</h2>
          <p>The model uses this to predict what you will need.</p>
          <div className="iv-day-fields">
            <div className="iv-day-field">
              <label htmlFor="iv-plan-date">Date</label>
              <input id="iv-plan-date" type="date" min={isoDaysFromNow(0)} value={planner.date} onChange={(event) => planner.setDate(event.target.value)} />
              <p className="iv-day-note iv-day-hint"><DateNote date={planner.date} onAuto={() => planner.setDate(isoDaysFromNow(1))} linkClass="iv-link iv-day-use" /></p>
            </div>
            <div className="iv-day-field">
              <label htmlFor="iv-plan-customers">Expected customers</label>
              <input id="iv-plan-customers" type="number" inputMode="numeric" min="0" max={MAX_CUSTOMERS} step="1" value={planner.customers} onChange={(event) => planner.setCustomers(event.target.value)} onKeyDown={onCustomersKey} aria-invalid={!planner.customersOk && planner.customers.trim() !== ''} aria-describedby="iv-plan-customers-note" />
              <CustomersNote planner={planner} />
            </div>
            {options.weather?.length > 0 && <div className="iv-day-field">
              <label htmlFor="iv-plan-weather">Weather</label>
              <span className="iv-day-select">
                <select id="iv-plan-weather" value={planner.weatherLoading ? '' : planner.weather} onChange={(event) => planner.setWeather(event.target.value)}>
                  {planner.weatherLoading && <option value="" disabled>{'\u2026'}</option>}
                  {options.weather.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
                <ChevronDown size={18} aria-hidden="true" />
              </span>
              <p className="iv-day-note iv-day-hint" aria-live="polite"><WeatherNote weather={planner.sky} date={planner.date} value={planner.weather} linkClass="iv-link iv-day-use" /></p>
            </div>}
          </div>
          <BufferField planner={planner} />
        </section>

        <div className="iv-plan-head">
          <div><h2>What's left in the kitchen?</h2><p>{stockError ? 'Type the amounts, then update the plan.' : 'Filled from your inventory. You can change any amount.'}</p></div>
          <div className="iv-tools">
            <span className="iv-plan-links">
              {planner.hasTyped && <button type="button" className="iv-link" onClick={planner.useMyStock}>Use my stock</button>}
              {planner.hasAmounts && <button type="button" className="iv-link" onClick={planner.clearAll}>Clear all</button>}
            </span>
            <label className="iv-search"><Search size={17} aria-hidden="true" /><input type="search" value={query} onChange={(event) => planner.setQuery(event.target.value)} placeholder="Find ingredient" aria-label="Find ingredient" /></label>
          </div>
        </div>

        {stockError && <p className="iv-plan-stocknote" role="alert">Could not read your stock. Type the amounts.</p>}

        {shown.length === 0 ? <div className="iv-empty"><p>No ingredient matches “{query.trim()}”.</p><button type="button" className="iv-btn is-outline" onClick={() => planner.setQuery('')}>Clear</button></div> : <ul className="iv-plan-grid">
          {shown.map((row, index) => {
            const value = stock[row.name] ?? '';
            const filled = value !== '' && Number(value) > 0;
            const id = `iv-plan-${index}-${row.name.replace(/[^a-z0-9]+/gi, '-')}`;
            const info = fromStock?.amounts[row.name];
            const own = row.name in typed;
            const differs = Boolean(info) && own && Number(value || 0) !== info.amount;
            const left = info ? [info.early > 0 && `${stockText(info.early, row.unit)} expires before this day`, info.expired > 0 && `${stockText(info.expired, row.unit)} expired`].filter(Boolean) : [];
            const lines = info ? [differs ? `Stock: ${stockText(info.amount, row.unit)}` : left.length === 0 && 'From stock', ...left].filter(Boolean) : [];
            return <li key={row.name} className={`iv-plan-row${filled ? ' has-value' : ''}`}>
              <div className="iv-plan-name">
                <label htmlFor={id}>{row.label}</label>
                {lines.length > 0 && <small id={`${id}-from`} className="iv-plan-from">{lines.join(' · ')}</small>}
              </div>
              <span className="iv-unit-field">
                <input id={id} type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={value} onChange={onAmount(row.name)} onKeyDown={onKeyDown} aria-describedby={lines.length > 0 ? `${id}-from` : undefined} />
                <span aria-hidden="true">{fieldUnit(row.unit)}</span>
              </span>
            </li>;
          })}
        </ul>}

        {fromStock && options.ingredients.length > 0 && <div className="iv-plan-summary">
          <p>{fromStock.matchedCount} of {options.ingredients.length} ingredients in this buying list come from your inventory. <button type="button" className="iv-link" aria-expanded={showDetails} aria-controls="iv-plan-unused" onClick={() => setShowDetails((open) => !open)}>{showDetails ? 'Hide details' : 'Show details'}</button></p>
          {showDetails && <div id="iv-plan-unused" className="iv-plan-unused">
            {fromStock.unmatched.length === 0 ? <p>Every item in your inventory is in this buying list.</p> : <>
              <p>Counted in What to cook, but not in What to buy:</p>
              <ul>{fromStock.unmatched.map((item) => <li key={item.id ?? item.name}><span>{item.name}</span><b>{itemStockText(item)}</b></li>)}</ul>
              <p>To count an item in What to buy, give it the same name as in this list with Edit item.</p>
            </>}
          </div>}
        </div>}

        {!isWide && <button type="button" className="iv-btn is-yellow iv-plan-wide-btn" onClick={onUpdate} disabled={planner.loading || !planner.canRun}>{planner.loading ? 'Updating…' : 'Update plan'}</button>}
        {!isWide && <PlanCard planner={planner} inline />}

        <p className="iv-plan-foot">What to cook checks your own dishes from the Cook a dish tab against your whole inventory. What to buy is a forecast for the ingredients listed here.</p>
      </>}
    </div>

    {isWide && options && <aside className="iv-card-col" hidden={!active} aria-label="Plan result"><PlanCard planner={planner} /></aside>}
  </>;
}
