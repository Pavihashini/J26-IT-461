import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Info, Loader2, Search } from 'lucide-react';
import { isoDaysFromNow } from '../data/mockData.js';
import { fetchForecastOptions, fetchStockPlan } from '../services/api.js';

const quantity = (value) => Number(value).toLocaleString('en-LK', { maximumFractionDigits: 2 });

// Friendly names and units are for the screen only; the API always gets the original ingredient names.
const friendlyName = (name) => name.split(' / ')[0].replace(/\s*\([^)]*\)/g, '').trim() || name;
const isPiece = (unit) => unit === 'piece' || unit === 'pieces';
const fieldUnit = (unit) => (isPiece(unit) ? 'pcs' : unit === 'loaf_450g' ? 'loaf' : unit);
const buyText = (name, amount, unit) => {
  const unitText = isPiece(unit) ? 'pcs' : unit === 'loaf_450g' ? (Number(amount) === 1 ? 'loaf' : 'loaves') : unit;
  return `${friendlyName(name)} ${quantity(amount)} ${unitText}`.trim();
};

const dateText = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
function planDateLine(iso) {
  const when = iso === isoDaysFromNow(0) ? 'today, ' : iso === isoDaysFromNow(1) ? 'tomorrow, ' : '';
  return `Plan for ${when}${dateText(iso)}.`;
}

function Note({ tone = 'info', children }) {
  return <div className={`iv-callout is-${tone}`}><Info size={16} aria-hidden="true" /><span>{children}</span></div>;
}

// All planner state lives here (the page owns it) so the hero, the ingredient list and the card agree and nothing is lost when switching tabs.
export function usePlanner(selectedDate, enabled) {
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState('');
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [restaurant, setRestaurant] = useState('');
  const [isHoliday, setIsHoliday] = useState(false);
  const [stock, setStock] = useState({});
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(false);
  const running = useRef(false);
  const mounted = useRef(true);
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

  const stockPayload = useMemo(() => {
    const payload = {};
    Object.entries(stock).forEach(([name, value]) => {
      if (value !== '' && Number(value) > 0) payload[name] = Number(value);
    });
    return payload;
  }, [stock]);
  const keyOf = (payloadStock, name, holiday) => JSON.stringify({ restaurant: name, holiday, stock: Object.keys(payloadStock).sort().map((key) => [key, payloadStock[key]]) });
  const currentKey = keyOf(stockPayload, restaurant, isHoliday);
  const changed = Boolean(result) && (result.key !== currentKey || result.date !== selectedDate);

  const update = async () => {
    if (running.current || !restaurant) return false;
    running.current = true;
    setLoading(true);
    setError('');
    const key = currentKey;
    try {
      const plan = await fetchStockPlan({ restaurant_name: restaurant, forecast_date: selectedDate, is_holiday: isHoliday, stock: stockPayload });
      if (mounted.current) setResult({ dishes: plan.dishes, date: selectedDate, key });
      return true;
    } catch (reason) {
      if (mounted.current) setError(reason.message);
      return false;
    } finally {
      running.current = false;
      if (mounted.current) setLoading(false);
    }
  };

  const setAmount = (name, value) => setStock((previous) => ({ ...previous, [name]: value }));
  const hasTyped = Object.values(stock).some((value) => value !== '');
  return { options, optionsError, optionsLoading, loadOptions, restaurant, setRestaurant, isHoliday, setIsHoliday, stock, setAmount, clearAmounts: () => setStock({}), hasTyped, query, setQuery, result, loading, error, changed, update };
}

/* ------------------------------------------------------------------ hero */
export function PlanHero({ planner, onUpdate }) {
  const { options, optionsError, optionsLoading, result } = planner;
  const dishCount = result ? result.dishes.filter((dish) => dish.max_portions > 0).length : 0;
  return <div className="iv-planhero">
    {result ? <div className="iv-planhero-main">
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
      <button type="button" className="iv-btn is-yellow iv-plan-go" onClick={onUpdate} disabled={planner.loading || !planner.restaurant}>{planner.loading ? 'Updating…' : 'Update plan'}</button>
    </div>}
    {!options && optionsLoading && !optionsError && <p className="iv-plan-wait" role="status"><Loader2 size={16} className="spin" aria-hidden="true" /> Loading ingredients…</p>}
  </div>;
}

/* ------------------------------------------------------------------ card */
function PlanCard({ planner, inline }) {
  const { result, error, changed } = planner;
  const cookable = result ? result.dishes.filter((dish) => dish.max_portions > 0).sort((a, b) => b.max_portions - a.max_portions) : [];
  const blocked = result ? result.dishes.filter((dish) => dish.max_portions === 0) : [];
  const top = cookable.reduce((max, dish) => Math.max(max, dish.max_portions), 0);
  const unitByIngredient = Object.fromEntries(planner.options.ingredients.map((item) => [item.name, item.unit]));

  return <div id={inline ? 'iv-plan-card' : undefined} className={`iv-card${inline ? ' is-inline' : ''}`} aria-live="polite">
    {error && <div className="iv-plan-alert"><Note tone="error">{error}</Note></div>}
    {changed && <div className="iv-plan-alert"><Note tone="warning">You changed something. Update the plan to refresh this.</Note></div>}
    {!result ? <div className="iv-plan-empty">
      <h2>Your plan will show here</h2>
      <p>Type the amounts left in the kitchen, then press “Update plan” to see what you can cook and what to buy.</p>
    </div> : <>
      <h2 className="iv-plan-h">You can cook</h2>
      <p className="iv-plan-sub">Most portions first.</p>
      {cookable.length === 0 ? <p className="iv-plan-none">Your stock is not enough for one portion of any dish.</p> : <ul className="iv-can-list">
        {cookable.map((dish) => <li key={dish.dish} className="iv-can-row">
          <strong>{dish.dish}</strong>
          <span className="iv-can-bar" aria-hidden="true"><i style={{ width: `${top > 0 ? Math.max(4, (dish.max_portions / top) * 100) : 0}%` }} /></span>
          <span className="iv-can-num">{dish.max_portions}<span className="iv-sr"> portions</span></span>
        </li>)}
      </ul>}
      {blocked.length > 0 && <section className="iv-buy">
        <h3>Buy to add these</h3>
        <p>Amounts cover 10 portions of each dish.</p>
        <ul>{blocked.map((dish) => <li key={dish.dish}>
          <strong>{dish.dish}</strong>
          <span>{dish.to_buy.map((item) => buyText(item.ingredient, item.quantity, unitByIngredient[item.ingredient])).join(', ')}</span>
        </li>)}</ul>
      </section>}
    </>}
  </div>;
}

/* ------------------------------------------------------------ the tab body */
export default function StockPlannerPanel({ planner, active, isWide, onUpdate }) {
  const { options, optionsError, optionsLoading, query, stock } = planner;

  const rows = useMemo(() => (options ? options.ingredients.map((item) => ({ ...item, label: friendlyName(item.name) })).sort((a, b) => a.label.localeCompare(b.label)) : []), [options]);
  const needle = query.trim().toLowerCase();
  const shown = needle ? rows.filter((row) => row.label.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle)) : rows;

  const onKeyDown = (event) => {
    if (event.key === '-' || event.key === 'e' || event.key === 'E') event.preventDefault();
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
        <div className="iv-plan-head">
          <div><h2>What's left in the kitchen?</h2><p>Type the amounts, then update the plan.</p></div>
          <div className="iv-tools">
            {planner.hasTyped && <button type="button" className="iv-link" onClick={planner.clearAmounts}>Clear amounts</button>}
            <label className="iv-search"><Search size={17} aria-hidden="true" /><input type="search" value={query} onChange={(event) => planner.setQuery(event.target.value)} placeholder="Find ingredient" aria-label="Find ingredient" /></label>
          </div>
        </div>

        {shown.length === 0 ? <div className="iv-empty"><p>No ingredient matches “{query.trim()}”.</p><button type="button" className="iv-btn is-outline" onClick={() => planner.setQuery('')}>Clear</button></div> : <ul className="iv-plan-grid">
          {shown.map((row, index) => {
            const value = stock[row.name] ?? '';
            const filled = value !== '' && Number(value) > 0;
            const id = `iv-plan-${index}-${row.name.replace(/[^a-z0-9]+/gi, '-')}`;
            return <li key={row.name} className={`iv-plan-row${filled ? ' has-value' : ''}`}>
              <label htmlFor={id}>{row.label}</label>
              <span className="iv-unit-field">
                <input id={id} type="number" inputMode="decimal" min="0" step="any" placeholder="0" value={value} onChange={onAmount(row.name)} onKeyDown={onKeyDown} />
                <span aria-hidden="true">{fieldUnit(row.unit)}</span>
              </span>
            </li>;
          })}
        </ul>}

        {!isWide && <button type="button" className="iv-btn is-yellow iv-plan-wide-btn" onClick={onUpdate} disabled={planner.loading || !planner.restaurant}>{planner.loading ? 'Updating…' : 'Update plan'}</button>}
        {!isWide && <PlanCard planner={planner} inline />}

        <p className="iv-plan-foot">Recipes are planning amounts per portion.{options.metrics?.warning ? ` Purchase amounts compare stock with the trained model’s expected use for the selected day (${options.metrics.warning}).` : ''}</p>
      </>}
    </div>

    {isWide && options && <aside className="iv-card-col" hidden={!active} aria-label="Plan result"><PlanCard planner={planner} /></aside>}
  </>;
}
