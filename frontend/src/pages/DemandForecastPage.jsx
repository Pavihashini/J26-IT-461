import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Cloud, CloudRain, Info, Loader2, LogOut, Minus, Plus, Sun, X } from 'lucide-react';
import { initialDishes, ingredientCatalog, todayISO } from '../data/mockData.js';
import { menuCategories } from '../data/restaurantMenu.js';
import { fetchCustomerSuggestion, fetchForecastOptions } from '../services/api.js';
import IngredientForecastPanel from '../components/IngredientForecastPanel.jsx';
import { Plate } from './HomePage.jsx';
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
const NOTICE = 'The dish forecasts, guest counts, and recipe quantities above are demonstration data. The ingredient quantity prediction is produced by a Random Forest Regressor trained on simulated data, so it demonstrates the method rather than proving real-world accuracy.';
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

// Saturday and Sunday sell most, Friday a little more, Monday less; other days follow the usual sales.
function weekdayFactor(iso) {
  const day = noon(iso).getDay();
  if (day === 0 || day === 6) return 1.12;
  if (day === 5) return 1.06;
  if (day === 1) return 0.94;
  return 1;
}
const expectedOf = (dish, factor) => Math.max(1, Math.round(dish.predicted * factor));
const suggestedOf = (dish, factor) => Math.ceil(dish.predicted * factor * (1 + dish.safetyPercent / 100));
const expectedTotal = (iso) => { const factor = weekdayFactor(iso); return initialDishes.reduce((sum, dish) => sum + expectedOf(dish, factor), 0); };

function changeText(weekday, factor) {
  const percent = Math.round(Math.abs(factor - 1) * 100);
  if (percent === 0) return `${weekday}, no change`;
  return `${weekday}, ${factor > 1 ? 'up' : 'down'} ${percent}%`;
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

function WeatherIcon({ name }) {
  const lower = String(name).toLowerCase();
  const Icon = lower.includes('rain') ? CloudRain : lower.includes('sun') ? Sun : Cloud;
  return <Icon size={18} aria-hidden="true" />;
}

/* ------------------------------------------------------------------ dialog */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Small screens open the dish card in a dialog: closes with the X or Escape, keeps focus inside and gives it back afterwards.
function Dialog({ ariaLabel, onClose, children }) {
  const ref = useRef(null);
  const opener = useRef(document.activeElement);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const node = ref.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!node.contains(document.activeElement)) (node.querySelector(FOCUSABLE) || node).focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...node.querySelectorAll(FOCUSABLE)].filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) { event.preventDefault(); node.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!node.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      const target = opener.current;
      if (target && document.contains(target) && typeof target.focus === 'function') target.focus();
    };
  }, []);

  return <div className="fc-backdrop">
    <div ref={ref} className="fc-dialog" role="dialog" aria-modal="true" aria-label={ariaLabel} tabIndex={-1}>
      <div className="fc-dialog-head"><button type="button" className="fc-x" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button></div>
      {children}
    </div>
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

function WhyBars({ row, weekday, factor }) {
  const bars = [
    { key: 'usual', value: row.dish.historical, label: 'Usual sales', tone: 'is-usual' },
    { key: 'base', value: row.dish.predicted, label: 'Base forecast', tone: 'is-base' },
    { key: 'day', value: row.expected, label: changeText(weekday, factor), tone: 'is-day' },
  ];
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

function DishCard({ row, maxExpected, weekday, factor, busiest, setPrepare, resetPrepare }) {
  const { dish, expected, prepare, suggested, below } = row;
  const [text, setText] = useState(null); // text typed in the field; null shows the real number
  const colour = below ? '#c43a2c' : '#f2b632';
  const lines = ingredientLines(dish, prepare);
  const spare = prepare - expected;
  const onType = (event) => {
    const raw = event.target.value;
    if (raw === '') { setText(''); return; }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    setText(null);
    setPrepare(dish.id, clampPortions(parsed));
  };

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
      <div className="fc-stepper">
        <button type="button" className="fc-step" onClick={() => { setText(null); setPrepare(dish.id, clampPortions(prepare - 1)); }} disabled={prepare <= 0} aria-label="One portion fewer"><Minus size={18} aria-hidden="true" /></button>
        <input id="fc-prepare" type="number" inputMode="numeric" min="0" max="999" step="1" value={text ?? String(prepare)} onChange={onType} onBlur={() => setText(null)} />
        <button type="button" className="fc-step" onClick={() => { setText(null); setPrepare(dish.id, clampPortions(prepare + 1)); }} disabled={prepare >= 999} aria-label="One portion more"><Plus size={18} aria-hidden="true" /></button>
      </div>
    </div>
    {prepare !== suggested && <button type="button" className="fc-link fc-suggest" onClick={() => { setText(null); resetPrepare(dish.id); }}>Use suggested {suggested}</button>}

    <h3 className="fc-card-h">Why {expected} orders</h3>
    <WhyBars row={row} weekday={weekday} factor={factor} />

    <h3 className="fc-card-h">Ingredients for {prepare} {portionWord(prepare)}</h3>
    {prepare === 0 ? <p className="fc-card-none">Nothing to prepare, so no ingredients are needed.</p> : <ul className="fc-ing">
      {lines.map((line) => <li key={line.key}><span>{line.name}</span><b>{amountText(line.total, line.unit)}</b></li>)}
    </ul>}
  </div>;
}

/* --------------------------------------------------------------- tab: plan */
function PlanTab({ active, isWide, rows, weekday, factor, selectedId, onChoose, cardOpen, onCloseCard, setPrepare, resetPrepare, suggestion, dayNote }) {
  const [category, setCategory] = useState('All');
  const [showAll, setShowAll] = useState(false);
  const maxExpected = Math.max(1, ...rows.map((row) => row.expected));
  const selected = rows.find((row) => row.dish.id === selectedId) || rows[0];
  const filtered = category === 'All' ? rows : rows.filter((row) => row.dish.category === category);
  const chosenIndex = filtered.findIndex((row) => row.dish.id === selected.dish.id);
  const expanded = showAll || category !== 'All' || chosenIndex >= FIRST_DISHES;
  const shown = expanded ? filtered : filtered.slice(0, FIRST_DISHES);
  const card = <DishCard key={selected.dish.id} row={selected} maxExpected={maxExpected} weekday={weekday} factor={factor} busiest={selected.dish.id === rows[0].dish.id} setPrepare={setPrepare} resetPrepare={resetPrepare} />;

  return <>
    <div className="fc-content is-plan" role="tabpanel" id="fc-panel-plan" aria-labelledby="fc-tab-plan" hidden={!active}>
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
      {!isWide && <p className="fc-card-foot is-inline">{dayNote}</p>}

      <details className="fc-how">
        <summary>How this is worked out</summary>
        <ul>
          <li>Usual sales are sample data for each dish, not real sales records.</li>
          <li>The weekday changes dish orders: Saturday and Sunday up 12%, Friday up 6%, Monday down 6%, other days as usual.</li>
          <li>Suggested portions add a safety buffer of {[...new Set(initialDishes.map((dish) => dish.safetyPercent))].join('% or ')}% to the expected orders and round up.</li>
          <li>The restaurant, date, weather and holiday change the customer number and the daily ingredient use. They do not change the dish orders, which follow the date only.</li>
          <li>Promotions are not included.</li>
          <li>{suggestion.status === 'ready' && suggestion.errorPercent !== null && suggestion.errorPercent !== undefined && Number.isFinite(Number(suggestion.errorPercent)) ? `The customer model was wrong by about ${Math.round(Number(suggestion.errorPercent))}% on average on test days.` : 'The customer model\u2019s average error is not available right now.'}{suggestion.warning ? ` ${suggestion.warning}` : ''}</li>
        </ul>
      </details>

      {!isWide && cardOpen && <Dialog ariaLabel={`${selected.dish.name}, prepare`} onClose={onCloseCard}>{card}</Dialog>}
    </div>
    {isWide && <aside className="fc-card-col" hidden={!active} aria-label="Selected dish">
      <div className="fc-card">{card}</div>
      <p className="fc-card-foot">{dayNote}</p>
    </aside>}
  </>;
}

/* ---------------------------------------------------- tab: ingredients needed */
function IngredientsTab({ active, rows, date }) {
  const requirements = useMemo(() => {
    const totals = new Map();
    rows.forEach(({ dish, prepare }) => {
      dish.recipe.forEach((line) => {
        const key = `${line.ingredientId}|${line.unit}`;
        const entry = totals.get(key) || { key, ingredientId: line.ingredientId, unit: line.unit, amount: 0, dishes: [] };
        entry.amount += prepare * line.amount;
        if (prepare > 0 && !entry.dishes.includes(dish.name)) entry.dishes.push(dish.name);
        totals.set(key, entry);
      });
    });
    return [...totals.values()]
      .map((entry) => ({ ...entry, name: ingredientById[entry.ingredientId]?.name || entry.ingredientId, amount: entry.unit === 'units' ? Math.round(entry.amount) : Number(entry.amount.toFixed(2)) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);
  const portions = rows.reduce((sum, row) => sum + row.prepare, 0);

  return <div className="fc-content is-wide" role="tabpanel" id="fc-panel-ingredients" aria-labelledby="fc-tab-ingredients" hidden={!active}>
    <h2 className="fc-h2">Combined ingredient quantity recommendation</h2>
    <p className="fc-lead">Shared ingredients are consolidated once across the selected preparation plan, avoiding duplicate totals.</p>
    <p className="fc-lead is-small">For {count(portions)} {portionWord(portions)} on {longDate(date)}. Change a prepare number on the Dish plan tab and these amounts update.</p>
    <ul className="fc-need-grid">
      {requirements.map((item) => <li className="fc-need" key={item.key}>
        <span className="fc-need-name">{item.name}</span>
        <strong>{item.amount.toLocaleString('en-LK', { maximumFractionDigits: 2 })} <small>{item.unit}</small></strong>
        <span className="fc-need-used">{item.dishes.length === 0 ? 'Not needed in this plan' : `Used in ${item.dishes.length > 1 ? `${item.dishes.length} dishes` : item.dishes[0]}`}</span>
      </li>)}
    </ul>
  </div>;
}

/* -------------------------------------------------------------------- page */
export default function DemandForecastPage({ selectedDate, setSelectedDate, prepQuantities, setPrepQuantities, user, onLogout, onOpenInventory }) {
  const [tab, setTab] = useState('plan');
  const [chosenId, setChosenId] = useState(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [restaurant, setRestaurant] = useState('');
  const [weather, setWeather] = useState('Sunny');
  const [isHoliday, setIsHoliday] = useState(false);
  const [suggestion, setSuggestion] = useState({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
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
        setWeather((current) => (data.weather?.includes(current) ? current : data.weather?.includes('Sunny') ? 'Sunny' : data.weather?.[0] || current));
      })
      .catch((reason) => { if (mounted.current) setOptionsError(reason.message); })
      .finally(() => { if (mounted.current) setOptionsLoading(false); });
  }, []);
  useEffect(() => { loadOptions(); }, [loadOptions]);

  // Asks the customer model for the four choices. Waits a moment after a change and ignores late answers from older choices.
  useEffect(() => {
    if (!options || !restaurant || !validDate) return undefined;
    let stale = false;
    setSuggestion({ status: 'loading' });
    const timer = setTimeout(() => {
      fetchCustomerSuggestion({ restaurant_name: restaurant, forecast_date: selectedDate, weather, is_holiday: isHoliday })
        .then((data) => { if (!stale && mounted.current) setSuggestion({ status: 'ready', value: data.customers, errorPercent: data.average_error_percent, warning: data.warning, date: selectedDate }); })
        .catch(() => { if (!stale && mounted.current) setSuggestion({ status: 'error' }); });
    }, ASK_DELAY);
    return () => { stale = true; clearTimeout(timer); };
  }, [options, restaurant, selectedDate, weather, isHoliday, validDate, attempt]);

  const retry = () => { if (!options) loadOptions(); else setAttempt((value) => value + 1); };

  /* dish numbers: they follow the date, typed numbers stay */
  const factor = validDate ? weekdayFactor(selectedDate) : 1;
  const weekday = validDate ? weekdayName(selectedDate) : '';
  const ranked = useMemo(() => initialDishes
    .map((dish, order) => ({ dish, order, expected: expectedOf(dish, factor), suggested: suggestedOf(dish, factor) }))
    .sort((a, b) => b.expected - a.expected || a.order - b.order), [factor]);
  const rows = useMemo(() => ranked.map((row) => {
    const typed = prepQuantities[row.dish.id];
    const prepare = Number.isFinite(typed) ? typed : row.suggested;
    return { ...row, prepare, below: prepare < row.expected };
  }), [ranked, prepQuantities]);
  const totalPrepare = rows.reduce((sum, row) => sum + row.prepare, 0);
  const totalExpected = rows.reduce((sum, row) => sum + row.expected, 0);
  const difference = totalPrepare - totalExpected;

  const setPrepare = (id, value) => setPrepQuantities((previous) => ({ ...previous, [id]: value }));
  const resetPrepare = (id) => setPrepQuantities((previous) => { const next = { ...previous }; delete next[id]; return next; });
  const chooseDish = (id) => { setChosenId(id); if (!isWide) setCardOpen(true); };

  /* the seven days */
  const inStrip = validDate && selectedDate >= stripStart && selectedDate <= addDays(stripStart, STRIP_DAYS - 1);
  useEffect(() => { if (validDate && !inStrip) setStripStart(selectedDate); }, [validDate, inStrip, selectedDate]);
  const firstDay = inStrip || !validDate ? stripStart : selectedDate;
  const days = useMemo(() => Array.from({ length: STRIP_DAYS }, (_, index) => { const date = addDays(firstDay, index); return { date, total: expectedTotal(date) }; }), [firstDay]);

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

  const dayNote = 'Dish numbers are sample forecasts: usual sales adjusted for the weekday.';
  const spareText = difference >= 0 ? `${count(difference)} ${portionWord(difference)} spare.` : `${count(-difference)} ${portionWord(-difference)} short.`;

  return <div className={`fc-page${isWide && tab === 'plan' ? ' has-card' : ''}`}>
    <div className="fc-forest" aria-hidden="true" />

    <header className="fc-header">
      <div className="fc-brand"><img src="/smartplate-logo.svg" alt="" width="36" height="36" /><span>SmartPlate</span></div>
      <nav className="fc-nav" aria-label="Main components">
        <button type="button" className="fc-nav-link is-active" aria-current="page">Demand forecast</button>
        <button type="button" className="fc-nav-link" onClick={onOpenInventory}>Inventory</button>
      </nav>
      <div className="fc-user">
        <span className="fc-avatar" aria-hidden="true">{initialsOf(name)}</span>
        <span className="fc-user-name">{name}</span>
        <button type="button" className="fc-logout" onClick={onLogout} aria-label="Log out" title="Log out"><LogOut size={19} aria-hidden="true" /></button>
      </div>
    </header>

    <section className="fc-hero-wrap" aria-label="Demand summary">
      <div className="fc-hero-main">
        <p className="fc-big" aria-hidden="true">{count(totalPrepare)}</p>
        <div className="fc-hero-text">
          <h1><span className="fc-sr">{count(totalPrepare)} </span>{totalPrepare === 1 ? 'portion' : 'portions'} to prepare for {weekday || 'the chosen day'}</h1>
          <p>{count(totalExpected)} orders expected. {spareText}</p>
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
        </div>
        <div className="fc-field is-weather">
          <span className="fc-label" id="fc-weather-label">Weather</span>
          <div className="fc-seg" role="radiogroup" aria-labelledby="fc-weather-label">
            {weatherChoices.map((entry) => <label key={entry} className={`fc-seg-opt${weather === entry ? ' is-on' : ''}${controlsOff ? ' is-off' : ''}`}>
              <input type="radio" name="fc-weather" value={entry} checked={weather === entry} onChange={() => setWeather(entry)} disabled={controlsOff} />
              <WeatherIcon name={entry} /><span>{entry}</span>
            </label>)}
          </div>
        </div>
        <div className="fc-field is-holiday">
          <span className="fc-label" id="fc-holiday-label">Holiday or festival</span>
          <label className="fc-switch">
            <input type="checkbox" role="switch" checked={isHoliday} onChange={(event) => setIsHoliday(event.target.checked)} aria-labelledby="fc-holiday-label" />
            <span className="fc-track" aria-hidden="true"><span className="fc-thumb" /></span>
            <span className="fc-switch-text">{isHoliday ? 'Yes' : 'No'}</span>
          </label>
        </div>
      </div>

      <div className="fc-customers" aria-live="polite">
        {customerLine}
        <span className="fc-customers-note">This also changes daily ingredient use. Dish orders follow the date only.</span>
      </div>

      <ul className="fc-days" aria-label="Choose a day">
        {days.map((day) => <li key={day.date}>
          <button type="button" className={`fc-day${day.date === selectedDate ? ' is-on' : ''}`} aria-pressed={day.date === selectedDate} onClick={() => setSelectedDate(day.date)} aria-label={`${longDate(day.date)}, ${count(day.total)} orders expected`}>
            <span className="fc-day-name">{shortWeekday(day.date)}</span>
            <span className="fc-day-date">{shortDate(day.date)}</span>
            <b className="fc-day-total">{count(day.total)}</b>
          </button>
        </li>)}
      </ul>
    </section>

    <div className="fc-tabs" role="tablist" aria-label="Forecast sections" onKeyDown={onTabKeyDown}>
      {TABS.map((entry) => <button type="button" key={entry.id} id={`fc-tab-${entry.id}`} ref={(node) => { tabRefs.current[entry.id] = node; }} role="tab" aria-selected={tab === entry.id} aria-controls={`fc-panel-${entry.id}`} tabIndex={tab === entry.id ? 0 : -1} className={`fc-tab${tab === entry.id ? ' is-active' : ''}`} onClick={() => goTo(entry.id)}>{entry.label}</button>)}
    </div>

    {validDate && <PlanTab active={tab === 'plan'} isWide={isWide} rows={rows} weekday={weekday} factor={factor} selectedId={chosenId} onChoose={chooseDish} cardOpen={cardOpen} onCloseCard={() => setCardOpen(false)} setPrepare={setPrepare} resetPrepare={resetPrepare} suggestion={suggestion} dayNote={dayNote} />}
    {validDate && <IngredientsTab active={tab === 'ingredients'} rows={rows} date={selectedDate} />}
    <div className="fc-content is-wide" role="tabpanel" id="fc-panel-daily" aria-labelledby="fc-tab-daily" hidden={tab !== 'daily'}>
      <IngredientForecastPanel selectedDate={selectedDate} options={options} optionsError={optionsError} optionsLoading={optionsLoading} onRetryOptions={loadOptions} restaurant={restaurant} weather={weather} isHoliday={isHoliday} heroCustomers={heroCustomers} />
    </div>

    <div className="fc-notice-wrap"><div className="fc-notice"><Info size={16} aria-hidden="true" /><span>{NOTICE}</span></div></div>
  </div>;
}
