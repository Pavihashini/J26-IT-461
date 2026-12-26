import React, { useMemo, useState } from 'react';
import { ChefHat, Cpu, Info, Layers, Loader2 } from 'lucide-react';
import { fetchConsumptionForecast } from '../services/api.js';
import { formatDate } from '../utils.js';

const unitLabel = (unit) => (unit === 'loaf_450g' ? 'loaf (450 g)' : unit);
const BUFFER_OPTIONS = [0, 5, 10, 15, 20];
const WHOLE_UNITS = ['piece', 'loaf_450g'];
const MAX_CUSTOMERS = 100000;

// Predicted use plus a safety buffer; whole items are rounded up so the kitchen never under-prepares.
function preparedQuantity(predicted, unit, bufferPercent) {
  const withBuffer = predicted * (1 + bufferPercent / 100);
  return WHOLE_UNITS.includes(unit) ? Math.ceil(withBuffer - 1e-9) : Math.round(withBuffer * 100) / 100;
}

function Note({ tone = 'info', children, role }) {
  return <div className={`fc-callout is-${tone}`} role={role}><Info size={16} aria-hidden="true" /><span>{children}</span></div>;
}

// Restaurant, weather and holiday come from the page header; the page also loads the options once and hands them down.
// heroCustomers = { status: 'loading' | 'ready' | 'error', value }: the customer number from the header.
export default function IngredientForecastPanel({ selectedDate, options, optionsError, optionsLoading, onRetryOptions, restaurant, weather, isHoliday, heroCustomers }) {
  const [typedCustomers, setTypedCustomers] = useState('');
  const [ownCustomers, setOwnCustomers] = useState(false);
  const [bufferPercent, setBufferPercent] = useState(10);
  const [history, setHistory] = useState({});
  const [result, setResult] = useState(null);
  const [used, setUsed] = useState(null); // the choices behind the saved result
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const heroReady = heroCustomers?.status === 'ready';
  const customers = ownCustomers ? typedCustomers : heroReady ? String(heroCustomers.value) : '';
  const customersOk = customers.trim() !== '' && Number.isFinite(Number(customers)) && Number(customers) >= 0 && Number(customers) <= MAX_CUSTOMERS;
  const customersValue = customersOk ? Math.round(Number(customers)) : null;
  const canPredict = Boolean(restaurant) && customersOk && !loading;
  const showUse = heroReady && ownCustomers && String(heroCustomers.value) !== typedCustomers;

  const stale = Boolean(result && used && (used.restaurant !== restaurant || used.weather !== weather || used.isHoliday !== isHoliday || used.customers !== customersValue || used.date !== selectedDate));

  const forecastByIngredient = useMemo(
    () => Object.fromEntries((result?.forecasts || []).map((row) => [row.ingredient, row.predicted_qty])),
    [result],
  );
  const maxQuantity = Math.max(0, ...Object.values(forecastByIngredient));
  const totalItems = result?.forecasts.filter((row) => row.predicted_qty > 0).length || 0;
  const unitByIngredient = useMemo(() => Object.fromEntries((options?.ingredients || []).map((item) => [item.name, item.unit])), [options]);
  const preparation = useMemo(
    () => (result?.forecasts || [])
      .filter((row) => row.predicted_qty > 0)
      .map((row) => ({ ...row, prepare: preparedQuantity(row.predicted_qty, row.unit, bufferPercent) }))
      .sort((a, b) => b.predicted_qty - a.predicted_qty)
      .slice(0, 8),
    [result, bufferPercent],
  );
  const recentUseCount = Object.values(history).filter((entry) => entry && (entry.previous_day_qty || entry.avg_7day_qty)).length;

  const updateHistory = (ingredient, field, value) => {
    setHistory((previous) => ({ ...previous, [ingredient]: { ...previous[ingredient], [field]: value } }));
  };

  const typeCustomers = (value) => { setOwnCustomers(true); setTypedCustomers(value); };
  const useHeroNumber = () => { setOwnCustomers(false); setTypedCustomers(''); };

  const runForecast = async () => {
    if (!canPredict) return;
    setLoading(true);
    setError('');
    const choices = { restaurant, weather, isHoliday, customers: customersValue, date: selectedDate };
    const payloadHistory = {};
    Object.entries(history).forEach(([ingredient, values]) => {
      const entry = {};
      if (values.previous_day_qty !== undefined && values.previous_day_qty !== '') entry.previous_day_qty = Number(values.previous_day_qty);
      if (values.avg_7day_qty !== undefined && values.avg_7day_qty !== '') entry.avg_7day_qty = Number(values.avg_7day_qty);
      if (Object.keys(entry).length) payloadHistory[ingredient] = entry;
    });

    try {
      const data = await fetchConsumptionForecast({
        restaurant_name: choices.restaurant,
        forecast_date: choices.date,
        estimated_customers: choices.customers,
        weather: choices.weather,
        is_holiday: choices.isHoliday,
        history: payloadHistory,
      });
      setResult(data);
      setUsed(choices);
    } catch (reason) {
      setError(reason.message);
    } finally {
      setLoading(false);
    }
  };

  const title = 'Required ingredient quantity · Random Forest Regressor';
  const subtitle = `Predicted ingredient consumption for ${formatDate(selectedDate)}, calculated by the trained model in the backend.`;
  const head = (tag) => <div className="fc-panel-head">
    <div><h2 className="fc-h2">{title}</h2><p className="fc-lead">{subtitle}</p></div>
    {tag}
  </div>;

  if (optionsError) {
    return <section className="fc-daily">
      {head(null)}
      <Note tone="warning">The forecasting model is unavailable: {optionsError}</Note>
      <div className="fc-daily-retry"><button type="button" className="fc-btn is-outline" onClick={onRetryOptions}>Try again</button></div>
    </section>;
  }

  if (!options) {
    return <section className="fc-daily">{head(null)}<div className="fc-loading"><Loader2 size={16} className="fc-spin" aria-hidden="true" /> {optionsLoading ? 'Loading model options…' : 'Model options are not loaded yet.'}</div></section>;
  }

  return <section className="fc-daily">
    {head(<span className="fc-metric"><Cpu size={12} aria-hidden="true" /> {options.metrics ? `R² ${options.metrics.R2.toFixed(3)} · MAE ${options.metrics.MAE.toFixed(2)}` : 'Random Forest'}</span>)}

    <div className="fc-daily-form">
      <div className="fc-daily-field">
        <label htmlFor="fc-daily-customers">Expected customers</label>
        <input id="fc-daily-customers" type="number" inputMode="numeric" min="0" max={MAX_CUSTOMERS} step="1" value={customers} onChange={(event) => typeCustomers(event.target.value)} aria-invalid={customers.trim() !== '' && !customersOk} aria-describedby="fc-daily-customers-note" />
        <p id="fc-daily-customers-note" className="fc-daily-note" aria-live="polite">
          {customers.trim() !== '' && !customersOk ? <span className="is-error">Enter a number from 0 to {MAX_CUSTOMERS.toLocaleString('en-LK')}.</span>
            : heroCustomers?.status === 'loading' && !ownCustomers ? 'Working out the customer number…'
            : heroCustomers?.status === 'error' && !ownCustomers ? 'The customer number is not available. Type how many customers you expect.'
            : !ownCustomers && heroReady ? 'From the number above the page.'
            : ownCustomers ? 'Your number.' : ''}
          {showUse && <> <button type="button" className="fc-link" onClick={useHeroNumber}>Use {Number(heroCustomers.value).toLocaleString('en-LK')}</button></>}
        </p>
      </div>
      <button type="button" className="fc-btn is-forest fc-daily-go" onClick={runForecast} disabled={!canPredict || !restaurant}>
        {loading ? <><Loader2 size={15} className="fc-spin" aria-hidden="true" /> Predicting…</> : 'Predict ingredients'}
      </button>
    </div>
    <p className="fc-daily-using">Using {restaurant || 'no restaurant'}, {weather ? weather.toLowerCase() : 'no weather'}{isHoliday ? ', holiday or festival' : ', regular day'}. Change these at the top of the page.</p>

    {error && <Note tone="warning" role="alert">{error}</Note>}
    {stale && <Note tone="warning" role="status">Your choices changed. Predict again.</Note>}
    {result && used && <p className="fc-daily-summary">{result.restaurant_name} · {result.day_of_week} · {totalItems} ingredients with predicted use</p>}

    {result && used && <>
      <div className="fc-factors">
        <span className="fc-factor-title"><Layers size={13} aria-hidden="true" /> Demand factors combined in this prediction</span>
        <span className="fc-chip">Restaurant: {result.restaurant_name}</span>
        <span className="fc-chip">Day: {result.day_of_week}</span>
        <span className="fc-chip">Weather: {used.weather}</span>
        <span className="fc-chip">Customers: {used.customers}</span>
        <span className="fc-chip">{used.isHoliday ? 'Holiday / festival' : 'Regular day'}</span>
        <span className="fc-chip">Recent use: {recentUseCount ? `${recentUseCount} entered` : 'auto'}</span>
      </div>

      <div className="fc-prep">
        <div className="fc-prep-head">
          <span className="fc-factor-title"><ChefHat size={13} aria-hidden="true" /> Kitchen preparation recommendation</span>
          <label className="fc-buffer">Safety buffer
            <select value={bufferPercent} onChange={(event) => setBufferPercent(Number(event.target.value))}>
              {BUFFER_OPTIONS.map((value) => <option key={value} value={value}>{value}%</option>)}
            </select>
          </label>
        </div>
        <p className="fc-lead is-small">Prepare the highest-use ingredients first: predicted use plus the buffer, rounded up for whole items.</p>
        <ol className="fc-prep-list">
          {preparation.map((row, index) => <li key={row.ingredient}>
            <div><strong>{index + 1}. {row.ingredient}</strong><small>Predicted use {row.predicted_qty.toLocaleString('en-LK', { maximumFractionDigits: 2 })} {unitLabel(unitByIngredient[row.ingredient] || row.unit)}</small></div>
            <span className="fc-pill">Prepare {row.prepare.toLocaleString('en-LK', { maximumFractionDigits: 2 })} {unitLabel(unitByIngredient[row.ingredient] || row.unit)}</span>
          </li>)}
        </ol>
      </div>
    </>}

    <table className="fc-table">
      <thead><tr><th>Ingredient</th><th>Yesterday's use</th><th>7-day average</th><th>Predicted consumption</th></tr></thead>
      <tbody>
        {options.ingredients.map((item) => {
          const predicted = forecastByIngredient[item.name];
          return <tr key={item.name}>
            <td className="fc-t-name"><strong>{item.name}</strong><span>{unitLabel(item.unit)}</span></td>
            <td><span className="fc-t-label">Yesterday's use</span><input className="fc-lag" type="number" min="0" step="any" placeholder="auto" aria-label={`Yesterday's use of ${item.name}`} value={history[item.name]?.previous_day_qty ?? ''} onChange={(event) => updateHistory(item.name, 'previous_day_qty', event.target.value)} /></td>
            <td><span className="fc-t-label">7-day average</span><input className="fc-lag" type="number" min="0" step="any" placeholder="auto" aria-label={`7-day average use of ${item.name}`} value={history[item.name]?.avg_7day_qty ?? ''} onChange={(event) => updateHistory(item.name, 'avg_7day_qty', event.target.value)} /></td>
            <td className="fc-t-result">
              {predicted === undefined ? <span className="fc-dash">—</span> : <div className="fc-result">
                <span className="fc-result-bar" aria-hidden="true"><i style={{ width: `${maxQuantity > 0 ? (predicted / maxQuantity) * 100 : 0}%` }} /></span>
                <span className="fc-pill">{predicted.toLocaleString('en-LK', { maximumFractionDigits: 2 })} {unitLabel(item.unit)}</span>
              </div>}
            </td>
          </tr>;
        })}
      </tbody>
    </table>

    <p className="fc-foot">Leave the recent-use fields as “auto” and the model fills typical values; entering real figures improves accuracy. {options.metrics?.warning}</p>
  </section>;
}
