import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { CalendarClock, CheckCircle2, ChefHat, Hourglass, Info, LogOut, Minus, PackageX, Pencil, Plus, Search, Trash2, TrendingDown, Truck, X } from 'lucide-react';
import { isoDaysFromNow } from '../data/mockData.js';
import { addInventoryDelivery, cookInventoryDish, correctInventoryBatch, correctWasteRecord, createInventoryItem, fetchCostSavings, fetchInventory, fetchInventoryDishes, fetchWasteRisk, recordInventoryWaste, removeInventoryItem, updateInventoryItem } from '../services/api.js';
import { formatDate, formatLKR } from '../utils.js';
import StockPlannerPanel, { PlanHero, usePlanner } from '../components/StockPlannerPanel.jsx';
import { restaurantMenu, menuCategories } from '../data/restaurantMenu.js';
import { Plate } from './HomePage.jsx';
import './InventoryRiskPage.css';

const periodOptions = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: '7 days' },
  { id: 'month', label: '30 days' },
];

const TABS = [
  { id: 'risk', label: 'Stock risk' },
  { id: 'cook', label: 'Cook a dish' },
  { id: 'plan', label: 'Plan and buy' },
  { id: 'cost', label: 'Cost and savings' },
];

const UNIT_OPTIONS = ['kg', 'g', 'L', 'mL', 'unit'];
const WASTE_REASONS = [
  { value: 'expired_stock', label: 'Expired stock' },
  { value: 'spoilage', label: 'Spoilage' },
  { value: 'overstocking', label: 'Overstocking' },
  { value: 'excess_preparation', label: 'Excess preparation' },
];
const reasonLabel = (value) => WASTE_REASONS.find((reason) => reason.value === value)?.label || value;

const round = (value) => Math.round(value * 1000) / 1000;
const UNIT_SIZE = { kg: ['mass', 1], g: ['mass', 0.001], L: ['volume', 1], mL: ['volume', 0.001], unit: ['count', 1] };
const convertUnit = (value, from, to) => {
  const [fromKind, fromSize] = UNIT_SIZE[from] || [];
  const [toKind, toSize] = UNIT_SIZE[to] || [];
  return fromKind && fromKind === toKind ? (value * fromSize) / toSize : value;
};
const isUnderstock = (item) => item.flags.includes('Understock') || item.flags.includes('Out of stock');
const levelOf = (item) => {
  const level = String(item.risk_level || '').toLowerCase();
  return level === 'high' || level === 'medium' ? level : 'low';
};
const isSlow = (item) => Boolean(item.slow_moving);
const quantityText = (value) => Number(round(value)).toLocaleString('en-LK', { maximumFractionDigits: 2 });
const unitText = (unit, value) => (unit === 'unit' || unit === 'units' ? (round(value) === 1 ? 'unit' : 'units') : unit);
const withUnit = (value, unit) => `${quantityText(value)} ${unitText(unit, value)}`;
const shortDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '—');
const initialsOf = (name) => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || 'U';

// "2 days left", "Expires today", "Expired" or "No stock" for the small line under each ring.
function daysLeftText(item) {
  if (item.stock <= 0) return 'No stock';
  const days = item.days_to_expiry;
  if (days === null || days === undefined) return 'No expiry date';
  if (days < 0) return 'Expired';
  if (days === 0) return 'Expires today';
  return `${days} day${days === 1 ? '' : 's'} left`;
}
const isUrgent = (item) => item.stock > 0 && item.days_to_expiry !== null && item.days_to_expiry !== undefined && item.days_to_expiry <= 2;

// FEFO estimate of what a waste entry costs, using each batch's own purchase cost (the backend does the real deduction).
function estimateLoss(item, quantity, batchId) {
  let left = quantity;
  let total = 0;
  for (const batch of item.batches) {
    if (batchId && batch.id !== batchId) continue;
    const take = Math.min(batch.quantity_remaining, left);
    total += take * batch.purchase_cost_per_unit;
    left -= take;
    if (left <= 0) break;
  }
  return total;
}

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    // The paper is narrower than the screen: switching layout while the list is printing would print the whole page.
    const update = () => { if (!document.documentElement.classList.contains('is-printing-list')) setMatches(list.matches); };
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/* ---------------------------------------------------------------- dialog */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const dialogStack = [];

// Centred white dialog over a dark backdrop: closes with the X, Escape or the form's own Cancel button, keeps keyboard focus inside while open and gives focus back to whatever opened it.
export function Dialog({ title, ariaLabel, onClose, children, size = 'form' }) {
  const ref = useRef(null);
  const opener = useRef(document.activeElement);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const titleId = useId();

  useEffect(() => {
    const node = ref.current;
    const token = {};
    dialogStack.push(token);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!node.contains(document.activeElement)) (node.querySelector(FOCUSABLE) || node).focus();

    const onKeyDown = (event) => {
      if (dialogStack[dialogStack.length - 1] !== token) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...node.querySelectorAll(FOCUSABLE)].filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!node.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      dialogStack.splice(dialogStack.indexOf(token), 1);
      document.body.style.overflow = previousOverflow;
      const target = opener.current;
      if (target && document.contains(target) && typeof target.focus === 'function') target.focus();
    };
  }, []);

  return <div className="iv-backdrop">
    <div ref={ref} className={`iv-dialog is-${size}`} role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : ariaLabel} tabIndex={-1}>
      <div className="iv-dialog-head">
        {title ? <h2 id={titleId}>{title}</h2> : <span />}
        <button type="button" className="iv-x" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button>
      </div>
      {children}
    </div>
  </div>;
}

export function FormError({ message }) {
  return message ? <p className="iv-form-error" role="alert">{message}</p> : null;
}

/* ----------------------------------------------------------- price field */
const money = (value) => `Rs. ${Number(value).toLocaleString('en-LK', { maximumFractionDigits: 2 })}`;

// The cost of one unit, with what it adds up to and a warning when it is far from the item's current cost.
// The warning never stops saving.
function CostField({ unit, value, onChange, quantity, tail, current = 0 }) {
  const cost = Number(value);
  const entered = value !== '' && Number.isFinite(cost) && cost >= 0;
  const amount = Number(quantity);
  const unusual = entered && current > 0 && (cost > current * 3 || cost < current / 3);
  return <div className="iv-cost-field">
    <label><span>Cost of 1 {unit} (LKR)</span><input type="number" min="0" step="any" value={value} onChange={onChange} placeholder="0" /></label>
    {entered && amount > 0 && <p className="iv-cost-sum" aria-live="polite">{quantityText(amount)} {unit} x {money(cost)} = {money(amount * cost)} {tail}</p>}
    {unusual && <p className="iv-cost-warn" role="alert">This is very different from the current cost of {money(current)} per {unit}. Is this the price of 1 {unit}?</p>}
  </div>;
}

/* ----------------------------------------------------------------- forms */
const emptyItemForm = { name: '', unit: 'kg', expectedUse: '', stock: '', costPerUnit: '', expiryInDays: '' };

// Ticked when the package has no date printed on it. The stock is then saved without an expiry date.
function NoDateCheck({ checked, onChange }) {
  return <label className="wide iv-check"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span>The package has no expiry date</span></label>;
}

function ItemForm({ initial, onSave, onClose, onRemove }) {
  const isEditing = Boolean(initial);
  const hasBatches = isEditing && initial.batches.length > 0;
  const [form, setForm] = useState(initial ? { ...emptyItemForm, name: initial.name, unit: initial.unit, expectedUse: initial.expected_weekly_usage } : emptyItemForm);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [noDate, setNoDate] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (!form.name.trim()) return setError('Enter an item name.');
    if (form.expectedUse === '' || Number(form.expectedUse) < 0) return setError('Enter the expected use for 7 days (0 or more).');
    const stock = Number(form.stock) || 0;
    if (!isEditing && stock > 0 && (form.costPerUnit === '' || (!noDate && form.expiryInDays === ''))) return setError(`For opening stock, fill in the cost of 1 ${form.unit} and days to expiry, or tick “The package has no expiry date”.`);
    setBusy(true);
    setError('');
    try {
      await onSave({ name: form.name.trim(), unit: form.unit, expected_weekly_usage: Number(form.expectedUse), stock, costPerUnit: Number(form.costPerUnit) || 0, expiryInDays: noDate ? null : Math.round(Number(form.expiryInDays) || 0) });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      await onRemove();
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
      setConfirmRemove(false);
    }
  };
  return <form className="iv-form" onSubmit={submit} noValidate>
    <div className="iv-form-grid">
      <label className="wide"><span>Item name</span><input type="text" value={form.name} onChange={set('name')} placeholder="e.g. Green chilli" autoFocus /></label>
      <label><span>Unit</span><select value={form.unit} onChange={set('unit')} disabled={hasBatches} title={hasBatches ? 'The unit cannot change once stock has been added' : undefined}>{UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
      <label><span>Expected use / 7d</span><input type="number" min="0" step="any" value={form.expectedUse} onChange={set('expectedUse')} placeholder="0" /></label>
      {!isEditing && <>
        <label><span>Opening stock (optional)</span><input type="number" min="0" step="any" value={form.stock} onChange={set('stock')} placeholder="0" /></label>
        <CostField unit={form.unit} value={form.costPerUnit} onChange={set('costPerUnit')} quantity={form.stock} tail="for this delivery" />
        <label><span>Days to expiry</span><input type="number" min="0" step="1" value={noDate ? '' : form.expiryInDays} onChange={set('expiryInDays')} placeholder={noDate ? 'No date' : '0'} disabled={noDate} /></label>
        <NoDateCheck checked={noDate} onChange={setNoDate} />
      </>}
    </div>
    <FormError message={error} />
    {confirmRemove && <div className="iv-confirm" role="group" aria-label="Confirm removal">
      <p>Remove {initial.name}? Its waste history is kept.</p>
      <div><button type="button" className="iv-btn is-danger" onClick={remove} disabled={busy}>Yes, remove</button><button type="button" className="iv-btn is-outline" onClick={() => setConfirmRemove(false)} disabled={busy} autoFocus>Keep it</button></div>
    </div>}
    <div className="iv-form-actions">
      {isEditing && onRemove && !confirmRemove && <button type="button" className="iv-remove" onClick={() => setConfirmRemove(true)}>Remove item</button>}
      <span className="iv-grow" />
      <button type="button" className="iv-btn is-outline" onClick={onClose}>Cancel</button>
      <button type="submit" className="iv-btn is-forest" disabled={busy}>{isEditing ? <><CheckCircle2 size={16} aria-hidden="true" /> Save changes</> : <><Plus size={16} aria-hidden="true" /> Add item</>}</button>
    </div>
  </form>;
}

function DeliveryForm({ item, onSave, onClose }) {
  const [form, setForm] = useState({ quantity: '', cost: item.unit_cost || '', expiry: isoDaysFromNow(7), reference: '' });
  const [noDate, setNoDate] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (!(Number(form.quantity) > 0)) return setError('Enter the quantity delivered.');
    if (form.cost === '' || Number(form.cost) < 0) return setError('Enter the purchase cost per unit.');
    if (!noDate && !form.expiry) return setError('Choose the expiry date, or tick “The package has no expiry date”.');
    setBusy(true);
    setError('');
    try {
      await onSave({ quantity: Number(form.quantity), purchase_cost_per_unit: Number(form.cost), expiry_date: noDate ? null : form.expiry, batch_reference: form.reference.trim() || null });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return <form className="iv-form" onSubmit={submit} noValidate>
    <div className="iv-form-grid">
      <label><span>Quantity ({item.unit})</span><input type="number" min="0" step="any" value={form.quantity} onChange={set('quantity')} placeholder="0" autoFocus /></label>
      <CostField unit={item.unit} value={form.cost} onChange={set('cost')} quantity={form.quantity} tail="for this delivery" current={item.unit_cost} />
      <label><span>Expiry date</span><input type="date" value={form.expiry} onChange={set('expiry')} disabled={noDate} /></label>
      <NoDateCheck checked={noDate} onChange={setNoDate} />
      <label className="wide"><span>Batch reference (optional)</span><input type="text" maxLength={120} value={form.reference} onChange={set('reference')} placeholder="Supplier invoice or label" /></label>
    </div>
    <FormError message={error} />
    <div className="iv-form-actions"><span className="iv-grow" /><button type="button" className="iv-btn is-outline" onClick={onClose}>Cancel</button><button type="submit" className="iv-btn is-forest" disabled={busy}><Truck size={16} aria-hidden="true" /> Add delivery</button></div>
  </form>;
}

function BatchForm({ item, batch, onSave, onClose }) {
  const [form, setForm] = useState({ remaining: batch.quantity_remaining, expiry: batch.expiry_date || '', cost: batch.purchase_cost_per_unit, reference: batch.batch_reference || '' });
  const [noDate, setNoDate] = useState(!batch.expiry_date);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (form.remaining === '' || Number(form.remaining) < 0) return setError('Enter the quantity remaining (0 or more).');
    if (Number(form.remaining) > batch.quantity_received) return setError(`Only ${batch.quantity_received} ${item.unit} was received in this batch. Use “Add delivery” for new stock.`);
    if (form.cost === '' || Number(form.cost) < 0) return setError('Enter the purchase cost per unit.');
    if (!noDate && !form.expiry) return setError('Choose the expiry date, or tick “The package has no expiry date”.');
    setBusy(true);
    setError('');
    try {
      await onSave({ quantity_remaining: Number(form.remaining), expiry_date: noDate ? null : form.expiry, purchase_cost_per_unit: Number(form.cost), batch_reference: form.reference.trim() });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return <form className="iv-form" onSubmit={submit} noValidate>
    <div className="iv-form-grid">
      <label><span>Remaining ({item.unit})</span><input type="number" min="0" step="any" value={form.remaining} onChange={set('remaining')} autoFocus /></label>
      <label><span>Expiry date</span><input type="date" value={form.expiry} onChange={set('expiry')} disabled={noDate} /></label>
      <CostField unit={item.unit} value={form.cost} onChange={set('cost')} quantity={form.remaining} tail="for the stock left" current={item.unit_cost} />
      <NoDateCheck checked={noDate} onChange={setNoDate} />
      <label className="wide"><span>Batch reference</span><input type="text" maxLength={120} value={form.reference} onChange={set('reference')} /></label>
    </div>
    <p className="iv-hint">{batch.quantity_received} {item.unit} was received on {formatDate(batch.received_date)}. Remaining stock cannot be more than that.</p>
    <FormError message={error} />
    <div className="iv-form-actions"><span className="iv-grow" /><button type="button" className="iv-btn is-outline" onClick={onClose}>Cancel</button><button type="submit" className="iv-btn is-forest" disabled={busy}><CheckCircle2 size={16} aria-hidden="true" /> Save batch</button></div>
  </form>;
}

function WasteForm({ item, onSave, onClose }) {
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState(item.flags.includes('Expired stock') ? 'expired_stock' : 'spoilage');
  const [batchId, setBatchId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = Number(quantity);
  const chosen = item.batches.find((batch) => String(batch.id) === batchId);
  const available = chosen ? chosen.quantity_remaining : item.stock;
  const submit = async (event) => {
    event.preventDefault();
    if (!(amount > 0)) return setError('Enter the quantity that was wasted.');
    if (amount > available) return setError(`Only ${round(available)} ${item.unit} is in stock${chosen ? ' in that batch' : ''}.`);
    setBusy(true);
    setError('');
    try {
      await onSave({ ingredient_id: item.id, quantity: amount, reason, batch_id: chosen ? chosen.id : null });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return <form className="iv-form" onSubmit={submit} noValidate>
    <div className="iv-form-grid">
      <label><span>Quantity wasted ({item.unit})</span><input type="number" min="0" step="any" value={quantity} onChange={(event) => { setQuantity(event.target.value); setError(''); }} placeholder="0" autoFocus /></label>
      <label><span>Reason</span><select value={reason} onChange={(event) => setReason(event.target.value)}>{WASTE_REASONS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}</select></label>
      <label><span>Estimated loss</span><input type="text" readOnly value={formatLKR(estimateLoss(item, Math.max(0, amount || 0), chosen?.id))} /></label>
      <label className="wide"><span>Take from</span><select value={batchId} onChange={(event) => setBatchId(event.target.value)}>
        <option value="">First-expiring batch first (automatic)</option>
        {item.batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.batch_reference || `Batch #${batch.id}`} · {batch.expiry_date ? `expires ${formatDate(batch.expiry_date)}` : 'no expiry date'} · {batch.quantity_remaining} {item.unit} left</option>)}
      </select></label>
    </div>
    <p className="iv-hint">Current stock {round(item.stock)} {item.unit} → {round(Math.max(0, item.stock - (amount || 0)))} {item.unit}. A record is added to Cost &amp; savings using today’s date.</p>
    <FormError message={error} />
    <div className="iv-form-actions"><span className="iv-grow" /><button type="button" className="iv-btn is-outline" onClick={onClose}>Cancel</button><button type="submit" className="iv-btn is-forest" disabled={busy}><PackageX size={16} aria-hidden="true" /> Record waste</button></div>
  </form>;
}

/* ------------------------------------------------------- small building blocks */
function Callout({ tone = 'info', children }) {
  return <div className={`iv-callout is-${tone}`}><Info size={16} aria-hidden="true" /><span>{children}</span></div>;
}

// Circular score gauge: starts at the top and fills clockwise to the risk score.
function RiskRing({ score, level, size, stroke }) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const percent = Math.max(0, Math.min(100, score));
  const centre = size / 2;
  return <span className={`iv-ring is-${level}`} style={{ width: size, height: size }}>
    <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true" focusable="false">
      <circle className="iv-ring-track" cx={centre} cy={centre} r={radius} fill="none" strokeWidth={stroke} />
      {percent > 0 && <circle className="iv-ring-fill" cx={centre} cy={centre} r={radius} fill="none" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - percent / 100)} transform={`rotate(-90 ${centre} ${centre})`} />}
    </svg>
    <span className="iv-ring-score">{score}</span>
  </span>;
}

/* --------------------------------------------------------------- hero bits */
const SPLIT_COLOURS = ['#f2b632', '#e9c463', '#ddd08f', '#b9cda3'];
const OTHERS_COLOUR = '#2f6149';

function splitParts(items) {
  const risky = items.filter((item) => item.value_at_risk > 0).sort((a, b) => b.value_at_risk - a.value_at_risk);
  const parts = risky.slice(0, 4).map((item, index) => ({ key: item.id, name: item.name, value: item.value_at_risk, colour: SPLIT_COLOURS[index] }));
  const others = risky.slice(4).reduce((sum, item) => sum + item.value_at_risk, 0);
  if (others > 0) parts.push({ key: 'others', name: 'Others', value: others, colour: OTHERS_COLOUR });
  return parts;
}

function Hero({ overview, loading, loadError }) {
  if (!overview) {
    return <div className="iv-hero">
      <h1 className="iv-hero-title">Inventory &amp; waste risk</h1>
      <p className="iv-hero-sub" role={loading ? 'status' : undefined}>{loading && !loadError ? 'Loading inventory…' : 'The inventory could not be loaded.'}</p>
    </div>;
  }
  const { summary, items } = overview;
  const amount = formatLKR(summary.value_at_risk);
  const shrink = amount.length <= 11 ? 1 : Math.max(0.5, 11 / amount.length);
  const parts = splitParts(items);
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const template = parts.map((part) => `minmax(var(--iv-split-min, 76px), ${Math.max(1, Math.round((part.value / total) * 1000))}fr)`).join(' ');
  const highText = summary.high_count === 0 ? 'No ingredients are high risk this week.' : summary.high_count === 1 ? '1 ingredient is high risk this week.' : `${summary.high_count} ingredients are high risk this week.`;
  return <div className="iv-hero">
    <p className="iv-amount" style={{ '--iv-shrink': shrink }}>{amount}</p>
    <h1 className="iv-hero-title">of stock could be wasted</h1>
    <p className="iv-hero-sub">{highText}</p>
    {parts.length > 0 && <div className="iv-split">
      <div className="iv-split-bar" style={{ gridTemplateColumns: template }} aria-hidden="true">{parts.map((part) => <span key={part.key} style={{ background: part.colour }} />)}</div>
      <ul className="iv-split-legend" style={{ gridTemplateColumns: template }}>{parts.map((part) => <li key={part.key}><i style={{ background: part.colour }} aria-hidden="true" /><span className="iv-split-name" title={part.name}>{part.name}</span><span className="iv-split-amount">{formatLKR(part.value)}</span></li>)}</ul>
    </div>}
  </div>;
}

/* -------------------------------------------------------------- AI model */
// The model's chance is never shown as certain.
const chanceText = (chance) => (chance < 0.01 ? 'under 1%' : chance > 0.99 ? 'over 99%' : `${Math.round(chance * 100)}%`);

const NO_CHANCE_TEXT = {
  'no stock': 'There is no stock to check.',
  expired: 'The stock has already expired.',
  'no expiry date': 'This stock has no expiry date, and the model needs one. The slow-moving check still covers it.',
  'more than 7 days left': 'The model only checks stock that expires within 7 days.',
  'no expected use': 'This item has no expected weekly use, so the model cannot estimate it.',
};

function whyNoChance(rows) {
  if (rows.length === 0) return NO_CHANCE_TEXT['no stock'];
  const reasons = new Set(rows.map((row) => row.reason));
  return (reasons.size === 1 && NO_CHANCE_TEXT[rows[0].reason]) || 'The model only checks unexpired stock that expires within 7 days, and no delivery here does.';
}

const oneDecimal = (value) => Math.round(value * 10) / 10;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const shareText = (share) => (share > 0 && share < 0.01 ? 'under 1%' : `${Math.round(share * 100)}%`);

// One plain sentence per model input. It states the fact; the points beside it show how the model used it.
const REASON_TEXT = {
  days_to_expiry: (value) => (value === 0 ? 'It expires today' : `It expires in ${plural(value, 'day')}`),
  batch_age_days: (value) => (value === 0 ? 'It arrived today' : `It arrived ${plural(value, 'day')} ago`),
  remaining_share: (value) => `${shareText(value)} of the delivery is still left`,
  days_of_cover: (value) => `It is enough for ${plural(oneDecimal(value), 'day')} of normal use`,
  cover_ahead_days: (value) => (value === 0 ? 'No other stock has to be used before it' : `Stock for ${plural(oneDecimal(value), 'day')} has to be used before it`),
  projected_unused_share: (value) => (value === 0 ? 'All of it should be used before it expires' : `About ${shareText(value)} of it may be unused when it expires`),
  recent_waste_share: (value) => (value === 0 ? 'None of this item was wasted in the last 30 days' : `Waste in the last 30 days was ${shareText(value)} of normal use`),
  weekend_days_left: (value) => (value === 0 ? 'No weekend day before it expires' : `${plural(value, 'weekend day')} before it expires`),
};
const REASONS_SHOWN = 3;

// Turns the SHAP values into rows of whole points that always add up to the chance shown.
function reasonRows(row) {
  const { base, effects } = row.explanation;
  const start = Math.round(base * 100);
  const end = Math.round(row.probability * 100);
  const reasons = effects
    .map((part) => ({ key: part.feature, text: REASON_TEXT[part.feature]?.(part.value), points: Math.round(part.effect * 100), size: Math.abs(part.effect) }))
    .filter((part) => part.text && part.points !== 0)
    .sort((a, b) => b.size - a.size)
    .slice(0, REASONS_SHOWN);
  const others = end - start - reasons.reduce((sum, part) => sum + part.points, 0);
  if (others !== 0) reasons.push({ key: 'others', text: 'Everything else', points: others });
  return { start, reasons };
}

function AiReasons({ row, batch, several }) {
  const { start, reasons } = reasonRows(row);
  const top = Math.max(1, ...reasons.map((part) => Math.abs(part.points)));
  return <div className="iv-ai-why">
    <h4>Why the model says this</h4>
    {several && <p className="iv-ai-which">For the delivery that expires {shortDate(batch.expiry_date)}, which has the highest chance.</p>}
    <ul>
      <li className="is-end"><span>Average delivery the model learned from</span><b>{start}%</b></li>
      {reasons.map((part) => <li key={part.key} className={part.points > 0 ? 'is-up' : 'is-down'}>
        <span>{part.text}<i aria-hidden="true" style={{ width: `${Math.max(3, (Math.abs(part.points) / top) * 100)}%` }} /></span>
        <b>{part.points > 0 ? '+' : '\u2212'}{Math.abs(part.points)}<span className="iv-sr"> points</span></b>
      </li>)}
      <li className="is-end"><span>This delivery</span><b>{chanceText(row.probability)}</b></li>
    </ul>
    <p className="iv-ai-note">Red raises the chance, green lowers it. This shows how the model reasons (SHAP), not a proven cause of waste.</p>
  </div>;
}

// ai = { data, failed, byBatch }. data is null while the first load runs or after a failure.
function AiBox({ item, ai }) {
  const [open, setOpen] = useState(false);
  const { data, failed, byBatch } = ai;
  const rows = item.batches.map((batch) => byBatch.get(batch.id)).filter(Boolean);
  const scored = rows.filter((row) => row.probability !== null);
  const alert = scored.some((row) => row.alert);
  const highest = scored.reduce((best, row) => (best && best.probability >= row.probability ? best : row), null);
  const percent = (value) => `${Math.round(value * 100)}%`;

  let body;
  if (failed) body = <p className="iv-ai-line">The waste model is not available right now.</p>;
  else if (!data || rows.length < item.batches.length) body = <p className="iv-ai-line" role="status">Checking with the AI model…</p>;
  else if (scored.length === 0) body = <p className="iv-ai-line">{whyNoChance(rows)}</p>;
  else body = <>
    <p className="iv-ai-line"><strong>{chanceText(highest.probability)}</strong> chance that some of this stock is wasted</p>
    <p className={`iv-ai-verdict ${alert ? 'is-alert' : 'is-ok'}`}>{alert ? 'At risk of waste' : 'Likely to be used in time'}</p>
    {highest.explanation && <AiReasons row={highest} batch={item.batches.find((batch) => batch.id === highest.batch_id)} several={scored.length > 1} />}
  </>;

  return <section className="iv-ai" aria-label="What the AI model says">
    <div className="iv-ai-head"><h3>What the AI model says</h3><span className="iv-pill is-low">Random Forest model</span></div>
    {body}
    <p className="iv-ai-note">Learned from deliveries and waste made by a computer program, not recorded ones. Use it as a hint, not a food safety check.</p>
    {data && <>
      <button type="button" className="iv-link iv-ai-more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>How good is this model?</button>
      {open && <div className="iv-ai-about">
        <p>Average precision {data.average_precision.toFixed(3)}, precision {percent(data.precision)}, recall {percent(data.recall)}. The rule score's average precision is {data.rule_score_average_precision.toFixed(3)}.</p>
        <p>{data.data_note}</p>
        <p>These scores show that the method works on this data.</p>
      </div>}
    </>}
  </section>;
}

/* ----------------------------------------------------------- item details */
function DetailPanel({ item, ai, note, onCook, onDelivery, onWaste, onEdit, onBatch }) {
  const level = levelOf(item);
  const batches = item.batches; // the backend sends them in the order they are used
  const undated = batches.filter((batch) => !batch.expiry_date);
  const first = batches[0];
  const oldestFirst = first ? batches.every((batch) => first.received_date <= batch.received_date) : false;
  const hasStock = item.stock > 0;
  const outNotes = [];
  if (!hasStock) outNotes.push('Out of stock');
  else if (isUnderstock(item)) outNotes.push('Running low');
  if (item.flags.includes('overstock')) outNotes.push('Overstocked');
  if (isSlow(item)) outNotes.push('Slow moving');
  const unusedShare = hasStock ? Math.round((item.at_risk_quantity / item.stock) * 100) : 0;

  let expiryLine = 'There is no stock, so nothing can expire.';
  if (hasStock && !item.earliest_expiry_date) expiryLine = 'No expiry date was entered for this stock.';
  else if (hasStock) {
    const days = item.days_to_expiry;
    expiryLine = days < 0 ? `The first delivery expired on ${shortDate(item.earliest_expiry_date)}.` : days === 0 ? 'The first delivery expires today.' : `The first delivery expires on ${shortDate(item.earliest_expiry_date)}, in ${days} day${days === 1 ? '' : 's'}.`;
  }
  if (undated.length > 0 && item.earliest_expiry_date) expiryLine += ` Another ${withUnit(item.undated_quantity, item.unit)} has no expiry date.`;
  const unusedLine = !hasStock || !item.earliest_expiry_date ? null : item.at_risk_quantity > 0 ? `About ${unusedShare}% of the stock (${withUnit(item.at_risk_quantity, item.unit)}) may go unused before it expires.` : undated.length > 0 ? 'All of the stock with a date should be used before it expires.' : 'All of the stock should be used before it expires.';

  const slowLine = !isSlow(item) ? null : item.days_of_cover === null ? 'No expected use is entered for this item, so this stock counts as slow moving.' : `The stock is enough for about ${plural(Math.round(item.days_of_cover), 'day')} of normal use. ${withUnit(item.slow_moving_quantity, item.unit)} (${formatLKR(item.slow_moving_value)}) is beyond 30 days of use.`;

  return <div className="iv-detail">
    <div className="iv-detail-top">
      <RiskRing score={item.risk_score} level={level} size={104} stroke={8} />
      <div className="iv-detail-id">
        <h2>{item.name}</h2>
        <span className={`iv-pill is-${level}`}>{item.risk_level} waste risk</span>
        {outNotes.length > 0 && <span className="iv-detail-note">{outNotes.join(' · ')}</span>}
      </div>
    </div>

    <dl className="iv-facts">
      <div><dt>In stock</dt><dd>{withUnit(item.stock, item.unit)}</dd></div>
      <div><dt>Expected 7-day use</dt><dd>{withUnit(item.expected_weekly_usage, item.unit)}</dd></div>
      <div><dt>At risk</dt><dd>{formatLKR(item.value_at_risk)}</dd></div>
    </dl>

    <h3>Why the score is {item.risk_score}</h3>
    <ul className="iv-why">
      <li><CalendarClock size={18} aria-hidden="true" /><span>{expiryLine}</span></li>
      {unusedLine && <li><PackageX size={18} aria-hidden="true" /><span>{unusedLine}</span></li>}
      {slowLine && <li><Hourglass size={18} aria-hidden="true" /><span>{slowLine}</span></li>}
      {item.waste_last_30_days > 0 && <li><TrendingDown size={18} aria-hidden="true" /><span>{withUnit(item.waste_last_30_days, item.unit)} was wasted in the last 30 days.</span></li>}
    </ul>

    <AiBox item={item} ai={ai} />

    <h3>What to do</h3>
    <p className="iv-todo">{item.recommendation}</p>

    <div className="iv-actions">
      <button type="button" className="iv-btn is-forest" onClick={() => onCook(item)}><ChefHat size={17} aria-hidden="true" /> Cook with it</button>
      <button type="button" className="iv-btn is-yellow" onClick={() => onDelivery(item)}><Truck size={17} aria-hidden="true" /> Add delivery</button>
      <button type="button" className="iv-btn is-outline" onClick={() => onWaste(item)} disabled={!hasStock}><Trash2 size={17} aria-hidden="true" /> Record waste</button>
      <button type="button" className="iv-btn is-outline" onClick={() => onEdit(item)}><Pencil size={17} aria-hidden="true" /> Edit item</button>
    </div>
    {note && <p className="iv-action-note" role="status">{note}</p>}

    <div className="iv-deliveries-head"><h3>Deliveries</h3>{first && <span>{oldestFirst ? 'Oldest is used first' : undated.length > 0 ? 'First to expire is used first, no date last' : 'First to expire is used first'}</span>}</div>
    {batches.length === 0 ? <p className="iv-muted-line">No stock in any batch. Use “Add delivery” when new stock arrives.</p> : <ul className="iv-deliveries">
      {batches.map((batch) => {
        const batchLevel = batch.risk_level ? batch.risk_level.toLowerCase() : 'low';
        return <li key={batch.id} className={batch.expired ? 'is-expired' : ''}>
          <div className="iv-delivery-main">
            <strong>{quantityText(batch.quantity_remaining)} {unitText(item.unit, batch.quantity_remaining)} at {formatLKR(batch.purchase_cost_per_unit)}/{item.unit}</strong>
            <span>{!batch.expiry_date ? `No expiry date, arrived ${shortDate(batch.received_date)}` : batch.expired ? `Expired ${shortDate(batch.expiry_date)}` : `Expires ${shortDate(batch.expiry_date)}`}{!batch.expired && batch.unused_at_expiry > 0 ? `, ${withUnit(batch.unused_at_expiry, item.unit)} may go unused` : ''}</span>
            {batch.batch_reference && <span>Ref {batch.batch_reference}</span>}
            {ai.byBatch.get(batch.id)?.probability != null && <span>AI: {chanceText(ai.byBatch.get(batch.id).probability)}</span>}
          </div>
          <div className="iv-delivery-side">
            {batch.expired && <span className="iv-pill is-high">Expired</span>}
            <span className={`iv-pill is-${['high', 'medium'].includes(batchLevel) ? batchLevel : 'low'}`}>{batch.risk_level} {batch.risk_score}</span>
            <button type="button" className="iv-icon-btn" onClick={() => onBatch(item, batch)} aria-label={`Correct batch ${batch.batch_reference || batch.id}`} title="Correct this batch"><Pencil size={16} aria-hidden="true" /></button>
          </div>
        </li>;
      })}
    </ul>}
  </div>;
}

/* ------------------------------------------------------------ stock risk tab */
function RiskTab({ active, isWide, overview, ai, change, dishState, onOpenCook, onOpenCost }) {
  const { items } = overview;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All');
  const [selectedId, setSelectedId] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [modal, setModal] = useState(null);
  const [wasteNotice, setWasteNotice] = useState('');
  const [cookNote, setCookNote] = useState('');

  const alertIds = useMemo(() => new Set((ai.data?.batches ?? []).filter((row) => row.alert).map((row) => row.ingredient_id)), [ai.data]);
  // Without the model there is no "AI alerts" pill, so that filter cannot stay chosen.
  const activeFilter = filter === 'AI alerts' && !ai.data ? 'All' : filter;
  const filterNames = ['All', 'High', 'Medium', 'Low', 'Running low', 'Slow moving', ...(ai.data ? ['AI alerts'] : [])];

  const counts = useMemo(() => ({
    All: items.length,
    High: items.filter((item) => levelOf(item) === 'high').length,
    Medium: items.filter((item) => levelOf(item) === 'medium').length,
    Low: items.filter((item) => levelOf(item) === 'low').length,
    'Running low': items.filter(isUnderstock).length,
    'Slow moving': items.filter(isSlow).length,
    'AI alerts': items.filter((item) => alertIds.has(item.id)).length,
  }), [items, alertIds]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = items.filter((item) => {
      if (needle && !item.name.toLowerCase().includes(needle)) return false;
      if (activeFilter === 'All') return true;
      if (activeFilter === 'Running low') return isUnderstock(item);
      if (activeFilter === 'Slow moving') return isSlow(item);
      if (activeFilter === 'AI alerts') return alertIds.has(item.id);
      return levelOf(item) === activeFilter.toLowerCase();
    });
    return matches.sort((a, b) => b.risk_score - a.risk_score || b.value_at_risk - a.value_at_risk);
  }, [items, query, activeFilter, alertIds]);

  const selected = visible.find((item) => item.id === selectedId) ?? (isWide ? visible[0] : undefined);
  const filtersActive = query.trim() !== '' || activeFilter !== 'All';
  const clearFilters = () => { setQuery(''); setFilter('All'); };

  useEffect(() => { setCookNote(''); }, [selected?.id]);
  useEffect(() => { if (isWide) setDetailOpen(false); }, [isWide]);

  const modalItem = modal ? items.find((item) => item.id === modal.id) : null;
  const modalBatch = modal?.kind === 'batch' && modalItem ? modalItem.batches.find((batch) => batch.id === modal.batchId) : null;
  const closeModal = () => setModal(null);
  const openModal = (next) => { setWasteNotice(''); setModal(next); };

  const pick = (item) => {
    setSelectedId(item.id);
    if (!isWide) setDetailOpen(true);
  };

  const cookWith = (item) => {
    if (dishState.loading) return setCookNote('The dishes are still loading. Try again in a moment.');
    if (dishState.error) return setCookNote(`Could not check the dishes: ${dishState.error}`);
    const dish = dishState.list.find((entry) => entry.recipe.some((line) => line.ingredient_id === item.id && line.ingredient_active));
    if (!dish) return setCookNote(`No dish uses ${item.name} yet.`);
    setCookNote('');
    setDetailOpen(false);
    return onOpenCook(dish.id);
  };

  const saveItem = async (values) => {
    if (modalItem) {
      const changes = { name: values.name, expected_weekly_usage: values.expected_weekly_usage };
      if (modalItem.batches.length === 0 && values.unit !== modalItem.unit) changes.unit = values.unit;
      await change(() => updateInventoryItem(modalItem.id, changes));
      setSelectedId(modalItem.id);
    } else {
      const created = await change(() => createInventoryItem({
        name: values.name,
        unit: values.unit,
        expected_weekly_usage: values.expected_weekly_usage,
        initial_delivery: values.stock > 0 ? { quantity: values.stock, purchase_cost_per_unit: values.costPerUnit, expiry_date: values.expiryInDays === null ? null : isoDaysFromNow(values.expiryInDays) } : null,
      }));
      clearFilters();
      setSelectedId(created.id);
    }
    closeModal();
  };

  const detailProps = {
    ai,
    note: cookNote,
    onCook: cookWith,
    onDelivery: (item) => openModal({ kind: 'delivery', id: item.id }),
    onWaste: (item) => openModal({ kind: 'waste', id: item.id }),
    onEdit: (item) => openModal({ kind: 'edit', id: item.id }),
    onBatch: (item, batch) => openModal({ kind: 'batch', id: item.id, batchId: batch.id }),
  };

  return <>
    <div className="iv-content is-risk" role="tabpanel" id="iv-panel-risk" aria-labelledby="iv-tab-risk" hidden={!active}>
      <div className="iv-toolbar">
        <div className="iv-pills is-wrap" role="group" aria-label="Filter by risk level">
          {filterNames.map((name) => <button type="button" key={name} className={`iv-filter${activeFilter === name ? ' is-active' : ''}`} aria-pressed={activeFilter === name} onClick={() => setFilter(name)}>{name}<b>{counts[name]}</b></button>)}
        </div>
        <div className="iv-tools">
          <label className="iv-search"><Search size={17} aria-hidden="true" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search items" aria-label="Search items" /></label>
          <button type="button" className="iv-btn is-forest iv-add" onClick={() => openModal({ kind: 'add' })}><Plus size={17} aria-hidden="true" /> Add item</button>
        </div>
      </div>

      {wasteNotice && <div className="iv-callout is-success"><CheckCircle2 size={16} aria-hidden="true" /><span>{wasteNotice}</span><button type="button" className="iv-link" onClick={() => { setWasteNotice(''); onOpenCost(); }}>View in Cost &amp; savings</button></div>}

      {visible.length === 0 ? <div className="iv-empty">
        <p>{items.length === 0 ? 'No inventory items yet. Use “Add item” to start tracking stock.' : 'No ingredients match your search or filter.'}</p>
        {items.length > 0 && filtersActive && <button type="button" className="iv-btn is-outline" onClick={clearFilters}>Clear</button>}
      </div> : <ul className="iv-grid">
        {visible.map((item) => {
          const level = levelOf(item);
          const isSelected = selected?.id === item.id && (isWide || detailOpen);
          return <li key={item.id}>
            <button type="button" className={`iv-tile${isSelected ? ' is-selected' : ''}`} aria-pressed={isSelected} aria-label={`${item.name}, risk score ${item.risk_score}, ${item.risk_level} risk`} onClick={() => pick(item)}>
              <RiskRing score={item.risk_score} level={level} size={122} stroke={9} />
              <span className={`iv-tile-name is-${level}`}>{item.name}</span>
              <span className="iv-tile-line"><b className={isUrgent(item) ? 'is-urgent' : ''}>{daysLeftText(item)}</b>{item.stock > 0 && <> · {withUnit(item.stock, item.unit)}</>}</span>
              <span className="iv-tile-risk">{item.value_at_risk > 0 ? `${formatLKR(item.value_at_risk)} at risk` : isSlow(item) ? 'Slow moving' : 'Nothing at risk'}</span>
            </button>
          </li>;
        })}
      </ul>}

      {/* The details come first, so the forms opened from them are drawn on top. */}
      {!isWide && detailOpen && selected && <Dialog ariaLabel={`${selected.name} details`} size="detail" onClose={() => setDetailOpen(false)}><DetailPanel key={selected.id} item={selected} {...detailProps} /></Dialog>}
      {modal?.kind === 'add' && <Dialog title="Add item" onClose={closeModal}><ItemForm onClose={closeModal} onSave={saveItem} /></Dialog>}
      {modal?.kind === 'edit' && modalItem && <Dialog title={`Edit ${modalItem.name}`} onClose={closeModal}><ItemForm key={modalItem.id} initial={modalItem} onClose={closeModal} onSave={saveItem} onRemove={async () => { await change(() => removeInventoryItem(modalItem.id)); setSelectedId(null); setDetailOpen(false); closeModal(); }} /></Dialog>}
      {modal?.kind === 'delivery' && modalItem && <Dialog title={`Add delivery · ${modalItem.name}`} onClose={closeModal}><DeliveryForm key={modalItem.id} item={modalItem} onClose={closeModal} onSave={async (payload) => { await change(() => addInventoryDelivery(modalItem.id, payload)); setSelectedId(modalItem.id); closeModal(); }} /></Dialog>}
      {modal?.kind === 'waste' && modalItem && <Dialog title={`Record waste · ${modalItem.name}`} onClose={closeModal}><WasteForm key={modalItem.id} item={modalItem} onClose={closeModal} onSave={async (payload) => {
        const result = await change(() => recordInventoryWaste(payload));
        const lost = result.records.reduce((sum, record) => sum + record.loss, 0);
        const quantity = result.records.reduce((sum, record) => sum + record.quantity, 0);
        setWasteNotice(`Recorded ${round(quantity)} ${modalItem.unit} of ${modalItem.name} as ${reasonLabel(payload.reason).toLowerCase()} (${formatLKR(lost)}). Stock reduced and the record was added to Cost & savings.`);
        closeModal();
      }} /></Dialog>}
      {modal?.kind === 'batch' && modalItem && modalBatch && <Dialog title={`Correct batch · ${modalItem.name}`} onClose={closeModal}><BatchForm key={modalBatch.id} item={modalItem} batch={modalBatch} onClose={closeModal} onSave={async (payload) => { await change(() => correctInventoryBatch(modalBatch.id, payload)); closeModal(); }} /></Dialog>}
    </div>

    {isWide && <aside className="iv-card-col" hidden={!active} aria-label="Selected item">
      {selected && <div className="iv-card"><DetailPanel key={selected.id} item={selected} {...detailProps} /></div>}
      {selected && <p className="iv-card-foot">The score is rule based: expiry, unused share and recent waste. Stock without a date uses its share beyond 30 days of use instead. The AI chance is separate.</p>}
    </aside>}
  </>;
}

/* --------------------------------------------------------------- cook tab */
const menuByName = new Map(restaurantMenu.map((entry) => [entry.name.trim().toLowerCase(), entry]));
const menuFor = (dish) => menuByName.get(String(dish.name).trim().toLowerCase());
const usableOf = (item) => round(item.batches.filter((batch) => !batch.expired).reduce((sum, batch) => sum + batch.quantity_remaining, 0));
const unitLabel = (unit) => (unit === 'unit' || unit === 'units' ? 'units' : unit);
const portionWord = (count) => (count === 1 ? 'portion' : 'portions');
const COOK_FIRST_ROWS = 12;

// One ingredient per row: a recipe that lists an ingredient twice has its amounts added together (converted to the ingredient's own unit).
function recipeNeeds(dish) {
  const needs = new Map();
  for (const line of dish.recipe || []) {
    const perPortion = convertUnit(line.quantity_per_portion, line.unit, line.ingredient_unit);
    const existing = needs.get(line.ingredient_id);
    if (existing) {
      existing.perPortion += perPortion;
      existing.active = existing.active && line.ingredient_active;
    } else {
      needs.set(line.ingredient_id, { id: line.ingredient_id, name: line.ingredient_name, unit: line.ingredient_unit, active: line.ingredient_active, perPortion });
    }
  }
  return [...needs.values()];
}

// "Enough for": the smallest (usable stock / amount per portion) across the recipe, rounded down. The ingredient that gives it runs out first.
function capacity(needs, itemsById) {
  let max = Infinity;
  let limiting = null;
  for (const need of needs) {
    const item = need.active ? itemsById.get(need.id) : undefined;
    let count = 0;
    if (item) {
      if (need.perPortion <= 0) continue;
      count = Math.floor(usableOf(item) / need.perPortion + 1e-9);
    }
    if (count < max) {
      max = count;
      limiting = { name: need.name, missing: !item };
    }
  }
  return { max: Number.isFinite(max) ? max : 0, limiting };
}

function buildDishInfos(dishes, itemsById) {
  return dishes.map((dish) => {
    const needs = recipeNeeds(dish);
    return { dish, needs, menu: menuFor(dish), cap: itemsById ? capacity(needs, itemsById) : null };
  });
}

function buildLines(info, itemsById, portionCount, overrides) {
  return info.needs.map((need) => {
    const item = need.active ? itemsById.get(need.id) : undefined;
    const raw = overrides[need.id];
    const needed = raw !== undefined ? Math.max(0, Number(raw) || 0) : round(need.perPortion * portionCount);
    const usable = item ? usableOf(item) : 0;
    return { ...need, item, needed, usable, expired: item ? round(item.stock - usable) : 0, after: item ? round(usable - needed) : null, input: raw !== undefined ? raw : String(needed) };
  });
}

// Round dish photo inside a progress ring; dishes without a photo get a chef hat.
function DishRing({ menu, size, thickness, gap, ring, color }) {
  if (menu?.image) return <Plate src={menu.image} size={size} ring={ring} thickness={thickness} gap={gap} color={color} />;
  const radius = (size - thickness) / 2;
  const centre = size / 2;
  const inset = ((thickness + gap) / size) * 100;
  return <div className="hp-plate">
    <svg className="hp-plate-ring" viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
      <circle cx={centre} cy={centre} r={radius} fill="none" stroke="#dbe3de" strokeWidth={thickness} />
      {ring > 0 && <circle cx={centre} cy={centre} r={radius} fill="none" stroke={color} strokeWidth={thickness} strokeLinecap="round" pathLength="100" strokeDasharray={`${ring * 100} 100`} transform={`rotate(-90 ${centre} ${centre})`} />}
    </svg>
    <span className="iv-plate-fallback" style={{ top: `${inset}%`, left: `${inset}%`, width: `${100 - 2 * inset}%`, height: `${100 - 2 * inset}%` }}><ChefHat size={Math.round(size * 0.3)} aria-hidden="true" /></span>
  </div>;
}

function CookHero({ info, portionCount, onPortions }) {
  const { max, limiting } = info.cap;
  const dishName = info.dish.name.toLowerCase();
  let sub;
  if (max === 0) sub = limiting ? `You cannot cook this yet: ${limiting.name} ${limiting.missing ? 'is not in the inventory list' : 'is finished'}.` : 'This dish has no ingredients to cook with.';
  else if (portionCount > max) sub = `Your stock is enough for only ${max}.`;
  else sub = `You have enough stock for up to ${max}.`;
  const shown = Math.min(portionCount, max);
  return <div className="iv-cookhero">
    <div className="iv-cookhero-main">
      <p className="iv-portions-big">{portionCount}</p>
      <div className="iv-cookhero-text">
        <h1>{portionWord(portionCount)} of {dishName}</h1>
        <p>{sub}</p>
      </div>
    </div>
    <input className="iv-slider" type="range" min={0} max={max} step={1} value={shown} disabled={max === 0} onChange={(event) => onPortions(event.target.value)} aria-label="Portions" style={{ '--iv-ratio': max > 0 ? shown / max : 0 }} />
    <div className="iv-slider-labels"><span>0</span><span>{max} {portionWord(max)}{limiting ? ` before ${limiting.name.toLowerCase()} run out` : ''}</span></div>
  </div>;
}

function CookCard({ info, itemsById, portionCount, cook }) {
  const { dish, needs, menu, cap } = info;
  const lines = buildLines(info, itemsById, portionCount, cook.overrides);
  const missing = lines.filter((line) => !line.item);
  const short = lines.filter((line) => line.item && line.needed > line.usable);
  const canCook = !cook.busy && portionCount > 0 && missing.length === 0 && short.length === 0 && lines.some((line) => line.needed > 0);
  const fits = portionCount <= cap.max;
  const ring = !fits ? 1 : cap.max > 0 ? portionCount / cap.max : 0;
  const step = (change) => cook.setPortions(String(Math.max(0, portionCount + change)));
  const onType = (event) => {
    const raw = event.target.value;
    const whole = Math.floor(Number(raw));
    cook.setPortions(raw === '' ? '' : Number.isFinite(whole) ? String(Math.max(0, whole)) : '0');
  };

  return <div className="iv-cookcard">
    <div className="iv-cook-top">
      <div className="iv-cook-photo"><DishRing menu={menu} size={104} thickness={7} gap={3} ring={ring} color={fits ? '#f2b632' : '#c43a2c'} /></div>
      <div>
        <h2>{dish.name}</h2>
        <p>{needs.length} ingredient{needs.length === 1 ? '' : 's'}</p>
      </div>
    </div>

    <div className="iv-portions-row">
      <label htmlFor="iv-cook-portions">Portions</label>
      <div className="iv-stepper">
        <button type="button" className="iv-step" onClick={() => step(-1)} disabled={portionCount <= 0} aria-label="One portion fewer"><Minus size={18} aria-hidden="true" /></button>
        <input id="iv-cook-portions" type="number" inputMode="numeric" min="0" step="1" value={cook.portions} onChange={onType} onBlur={() => { if (cook.portions !== String(portionCount)) cook.setPortions(String(portionCount)); }} />
        <button type="button" className="iv-step" onClick={() => step(1)} aria-label="One portion more"><Plus size={18} aria-hidden="true" /></button>
      </div>
    </div>

    <div className="iv-cook-head" aria-hidden="true"><span>Ingredient</span><span>Use</span><span>Stock after</span></div>
    <ul className="iv-cook-list">
      {lines.map((line) => {
        const isShort = line.item && line.needed > line.usable;
        return <li key={line.id} className="iv-cook-row">
          <div className="iv-cook-name">
            <strong>{line.name}</strong>
            {line.item ? <small>Have {withUnit(line.usable, line.unit)}</small> : <small>Not in the inventory list</small>}
            {line.expired > 0 && <small>+ {withUnit(line.expired, line.unit)} expired, not used</small>}
          </div>
          <label className={`iv-amount-field${isShort ? ' is-short' : ''}`}>
            <input type="number" min="0" step="any" aria-label={`Quantity of ${line.name} needed`} value={line.input} onChange={(event) => cook.setOverride(line.id, event.target.value)} />
            <span>{unitLabel(line.unit)}</span>
          </label>
          <div className={`iv-after${isShort ? ' is-short' : ''}`}>{!line.item ? '—' : isShort ? `Short by ${withUnit(round(line.needed - line.usable), line.unit)}` : withUnit(line.after, line.unit)}</div>
        </li>;
      })}
    </ul>
    {Object.keys(cook.overrides).length > 0 && <button type="button" className="iv-link iv-reset" onClick={cook.resetOverrides}>Reset amounts</button>}

    <div className="iv-cook-notes">
      {missing.length > 0 && <Callout tone="warning">{missing.map((line) => line.name).join(', ')} {missing.length === 1 ? 'is' : 'are'} not in the inventory list, so this dish cannot be cooked until {missing.length === 1 ? 'it is' : 'they are'} added again.</Callout>}
      {short.length > 0 && <Callout tone="warning">Not enough unexpired stock for {short.map((line) => line.name).join(', ')}. Lower the portions or restock first.</Callout>}
      {cook.error && <Callout tone="warning">{cook.error}</Callout>}
      {cook.message && <Callout>{cook.message}</Callout>}
    </div>

    <button type="button" className="iv-btn is-yellow iv-cook-btn" disabled={!canCook} onClick={() => cook.run(info, lines, portionCount)}><ChefHat size={20} aria-hidden="true" /> {cook.busy ? 'Updating stock…' : 'Cook and update stock'}</button>
    <p className="iv-cook-foot">First to expire is used first.</p>
  </div>;
}

function CookTab({ active, isWide, dishState, infos, activeInfo, itemsById, portionCount, cook }) {
  const [category, setCategory] = useState('All');
  const [showAll, setShowAll] = useState(false);
  const categories = menuCategories.filter((name) => infos.some((info) => info.menu?.category === name));
  const filtered = category === 'All' ? infos : infos.filter((info) => info.menu?.category === category);
  const chosenIndex = activeInfo ? filtered.findIndex((info) => info.dish.id === activeInfo.dish.id) : -1;
  const expanded = showAll || chosenIndex >= COOK_FIRST_ROWS;
  const shown = expanded ? filtered : filtered.slice(0, COOK_FIRST_ROWS);
  const ready = Boolean(itemsById) && infos.length > 0 && activeInfo;

  const choose = (info) => {
    cook.chooseDish(info.dish.id);
    if (!isWide) cook.openCard();
  };

  return <>
    <div className="iv-content is-risk" role="tabpanel" id="iv-panel-cook" aria-labelledby="iv-tab-cook" hidden={!active}>
      {dishState.loading && !dishState.error && <Callout><span role="status">Loading dishes…</span></Callout>}
      {dishState.error && <Callout tone="warning">{dishState.error}</Callout>}
      {!dishState.loading && !dishState.error && infos.length === 0 && <Callout>No dishes are set up yet. Load the demo dishes with “python seed_inventory.py”.</Callout>}
      {infos.length > 0 && !itemsById && <Callout><span role="status">Loading inventory…</span></Callout>}
      {ready && <>
        <div className="iv-toolbar">
          <div className="iv-pills" role="group" aria-label="Filter by category">
            <button type="button" className={`iv-filter${category === 'All' ? ' is-active' : ''}`} aria-pressed={category === 'All'} onClick={() => setCategory('All')}>All<b>{infos.length}</b></button>
            {categories.map((name) => <button type="button" key={name} className={`iv-filter${category === name ? ' is-active' : ''}`} aria-pressed={category === name} onClick={() => setCategory(name)}>{name}</button>)}
          </div>
          <p className="iv-ring-hint">Ring shows if {portionCount} {portionWord(portionCount)} fit your stock</p>
        </div>
        {filtered.length === 0 ? <div className="iv-empty"><p>No dishes in this category.</p></div> : <ul className="iv-dish-grid">
          {shown.map((info) => {
            const isChosen = info.dish.id === activeInfo.dish.id;
            const { max, limiting } = info.cap;
            const fits = portionCount <= max;
            const ring = fits ? 1 : max / portionCount;
            const colour = !fits ? '#c43a2c' : isChosen ? '#f2b632' : '#2a7a4f';
            return <li key={info.dish.id}>
              <button type="button" className={`iv-dish${isChosen ? ' is-selected' : ''}`} aria-pressed={isChosen} onClick={() => choose(info)}>
                <span className="iv-dish-photo"><DishRing menu={info.menu} size={132} thickness={8} gap={4} ring={ring} color={colour} /></span>
                <span className="iv-dish-name">{info.dish.name}</span>
                <span className={`iv-dish-enough${fits ? '' : ' is-red'}`}>Enough for {max}</span>
                {!fits && limiting && <span className="iv-dish-note">{limiting.missing ? `Missing ${limiting.name.toLowerCase()}` : `Not enough ${limiting.name.toLowerCase()}`}</span>}
              </button>
            </li>;
          })}
        </ul>}
        {!expanded && filtered.length > COOK_FIRST_ROWS && <div className="iv-more"><button type="button" className="iv-btn is-outline" onClick={() => setShowAll(true)}>Show all {filtered.length} dishes</button></div>}
        {!isWide && cook.cardOpen && <Dialog ariaLabel={`${activeInfo.dish.name}, cook`} size="detail" onClose={cook.closeCard}><CookCard key={activeInfo.dish.id} info={activeInfo} itemsById={itemsById} portionCount={portionCount} cook={cook} /></Dialog>}
      </>}
    </div>

    {isWide && <aside className="iv-card-col" hidden={!active} aria-label="Selected dish">
      {ready && <div className="iv-card"><CookCard key={activeInfo.dish.id} info={activeInfo} itemsById={itemsById} portionCount={portionCount} cook={cook} /></div>}
    </aside>}
  </>;
}

/* --------------------------------------------------------- cost & savings tab */
const REASON_COLOURS = { expired_stock: '#c43a2c', spoilage: '#f2b632', excess_preparation: '#90c0a5', overstocking: '#2a7a4f' };
const reasonColour = (reason) => REASON_COLOURS[reason] || '#9aa8a0';
const periodWords = (period) => (period === 'day' ? 'today' : period === 'week' ? 'the last 7 days' : 'the last 30 days');
const RECORD_STEP = 5;
const RISK_STEP = 4;
const FIX_COUNT = 5;

// Holds the period, the report and the savings percent, so the hero, the left side and the card always agree.
function useCostReport(version, enabled) {
  const [period, setPeriod] = useState('month');
  const [percent, setPercent] = useState(20);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setLoading(true);
    fetchCostSavings(period)
      .then((data) => { if (!cancelled) { setReport(data); setError(''); } })
      .catch((failure) => { if (!cancelled) setError(failure.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, period, version, reload]);

  return { period, setPeriod, percent, setPercent, report, loading, error, retry: () => setReload((count) => count + 1), stale: Boolean(report) && report.period !== period };
}

// Every calendar day from from_date to to_date, so days without waste stay empty.
function calendarDays(from, to) {
  const days = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let time = Date.parse(`${from}T00:00:00Z`); time <= end && days.length < 400; time += 86400000) days.push(new Date(time).toISOString().slice(0, 10));
  return days;
}

function PeriodSwitch({ period, onChange }) {
  return <div className="iv-seg" role="group" aria-label="Reporting period">
    {periodOptions.map((option) => <button key={option.id} type="button" className={period === option.id ? 'is-on' : undefined} aria-pressed={period === option.id} onClick={() => onChange(option.id)}>{option.label}</button>)}
  </div>;
}

function CostHero({ cost }) {
  const { report, period, setPeriod, loading, error, stale } = cost;
  const toggle = <PeriodSwitch period={period} onChange={setPeriod} />;
  if (!report) {
    return <div className="iv-costhero">
      <div className="iv-costhero-main is-start">
        <div className="iv-costhero-text">
          <h1>Cost and savings</h1>
          <p role={error ? undefined : 'status'}>{error ? 'The report could not be loaded.' : loading ? 'Loading the report…' : ''}</p>
        </div>
        {toggle}
      </div>
    </div>;
  }

  const total = report.recorded_waste_cost;
  const amount = formatLKR(total);
  const shrink = amount.length <= 10 ? 1 : Math.max(0.4, (10 / amount.length) ** 1.3);
  const words = periodWords(report.period);
  const count = report.record_count;
  const sub = count === 0 ? `No waste recorded ${report.period === 'day' ? words : `in ${words}`}.` : `${count} ${count === 1 ? 'record' : 'records'} ${report.period === 'day' ? words : `in ${words}`}.`;

  const days = calendarDays(report.from_date, report.to_date);
  const costByDay = new Map();
  report.trend.forEach((point) => costByDay.set(point.date, (costByDay.get(point.date) || 0) + point.cost));
  const top = Math.max(0, ...days.map((day) => costByDay.get(day) || 0));
  const topIndex = days.findIndex((day) => (costByDay.get(day) || 0) === top);
  const showChart = report.period !== 'day' && total > 0 && top > 0 && days.length > 1;
  const edge = Math.ceil(days.length * 0.12);
  const mid = Math.floor((days.length - 1) / 2);

  return <div className={`iv-costhero${stale ? ' is-stale' : ''}`}>
    <div className="iv-costhero-main">
      <p className="iv-cost-big" style={{ '--iv-shrink': shrink }}>{amount}</p>
      <div className="iv-costhero-text">
        <h1>lost to waste</h1>
        <p>{sub}</p>
      </div>
      {toggle}
    </div>
    {showChart && <div className="iv-trend" role="group" aria-label="Waste cost for each day">
      <div className="iv-trend-bars" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
        {days.map((day, index) => {
          const value = costByDay.get(day) || 0;
          const place = index < edge ? ' is-start' : index >= days.length - edge ? ' is-end' : '';
          const text = `${shortDate(day)}: ${formatLKR(value)}`;
          return <div key={day} className={`iv-trend-slot${place}`} style={{ '--h': `${Math.max(4, (value / top) * 66)}px` }}>
            {value > 0 && <span className="iv-trend-bar" tabIndex={0} role="img" aria-label={text}><span className="iv-trend-tip" aria-hidden="true">{text}</span></span>}
            {index === topIndex && <span className="iv-trend-max" aria-hidden="true">{formatLKR(value)}</span>}
          </div>;
        })}
      </div>
      <div className="iv-trend-axis" aria-hidden="true">
        <span className="is-first">{shortDate(days[0])}</span>
        <span className="is-mid" style={{ left: `${((mid + 0.5) / days.length) * 100}%` }}>{shortDate(days[mid])}</span>
        <span className="is-last">Today</span>
      </div>
      <ul className="iv-sr">{days.filter((day) => costByDay.get(day) > 0).map((day) => <li key={day}>{shortDate(day)}: {formatLKR(costByDay.get(day))}</li>)}</ul>
    </div>}
  </div>;
}

// Lost (waste records) and at risk (stock) joined by ingredient, best five first.
function buildFixList(report, itemsById) {
  const rows = new Map();
  const row = (id, name) => {
    if (!rows.has(id)) rows.set(id, { id, name, lost: 0, risk: 0 });
    return rows.get(id);
  };
  report.by_ingredient.forEach((entry) => { if (entry.ingredient_id != null) row(entry.ingredient_id, entry.name).lost += entry.cost; });
  report.value_at_risk_items.forEach((entry) => { if (entry.ingredient_id != null) row(entry.ingredient_id, entry.name).risk += entry.value_at_risk; });
  return [...rows.values()]
    .map((entry) => ({ ...entry, name: itemsById?.get(entry.id)?.name || entry.name, total: entry.lost + entry.risk }))
    .filter((entry) => entry.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, FIX_COUNT);
}

function riskLine(entry, itemsById) {
  const item = itemsById?.get(entry.ingredient_id);
  const quantity = withUnit(entry.at_risk_quantity, entry.unit);
  const days = entry.days_to_expiry;
  const left = days === null || days === undefined ? '' : days < 0 ? 'Expired' : days === 0 ? 'Expires today' : `${days} day${days === 1 ? '' : 's'} left`;
  return { name: item?.name || entry.name, text: left ? `${quantity}, ${left}` : quantity };
}

function CostCard({ cost, itemsById, allRisk, onToggleRisk }) {
  const { report, percent, setPercent } = cost;
  const words = periodWords(report.period);
  const saving = report.recorded_waste_cost * (percent / 100);
  const amount = formatLKR(saving);
  const shrink = amount.length <= 10 ? 1 : Math.max(0.5, 10 / amount.length);
  const risky = report.value_at_risk_items;
  const shown = allRisk ? risky : risky.slice(0, RISK_STEP);
  return <div className="iv-save">
    <h2 className="iv-save-h">What could you save?</h2>
    <p className="iv-save-sub">If you waste <b>{percent}%</b> less than {words}</p>
    <p className="iv-save-amt" style={{ '--iv-shrink': shrink }} aria-live="polite">{amount}</p>
    <input className="iv-save-range" type="range" min="0" max="50" step="5" value={percent} onChange={(event) => setPercent(Number(event.target.value))} aria-label="Waste reduction in percent" aria-valuetext={`${percent} percent`} style={{ '--iv-ratio': percent / 50 }} />
    <div className="iv-save-scale" aria-hidden="true"><span>0%</span><span>25%</span><span>50%</span></div>
    <p className="iv-save-note">This is an estimate you can adjust, not a prediction.</p>

    <div className="iv-risk-head">
      <h3>Stock still at risk</h3>
      <strong>{formatLKR(report.inventory_value_at_risk)}</strong>
    </div>
    <p className="iv-risk-sub">Not counted as lost unless you record it as waste.</p>
    {risky.length === 0 ? <p className="iv-risk-none">No stock is at risk right now.</p> : <ul className="iv-risk-list">
      {shown.map((entry) => {
        const line = riskLine(entry, itemsById);
        return <li key={entry.ingredient_id}>
          <div><strong>{line.name}</strong><span>{line.text}</span></div>
          <b>{formatLKR(entry.value_at_risk)}</b>
        </li>;
      })}
    </ul>}
    {risky.length > RISK_STEP && <button type="button" className="iv-btn is-outline iv-risk-more" aria-expanded={allRisk} onClick={onToggleRisk}>{allRisk ? 'See fewer' : `See all ${risky.length}`}</button>}

    <div className="iv-save-real">
      <strong>Real savings are not available yet</strong>
      <p>They need records from before and after you start using SmartPlate.</p>
    </div>
  </div>;
}

function CostTab({ active, isWide, cost, itemsById, change }) {
  const { report, loading, error, retry, stale } = cost;
  const [allRecords, setAllRecords] = useState(false);
  const [allRisk, setAllRisk] = useState(false);
  const [saveError, setSaveError] = useState('');

  // Enter or leaving the field saves; Escape and any error put the old value back.
  const commitRecord = async (record, key, input) => {
    const old = record[key];
    const raw = input.value.trim();
    const next = Number(raw);
    if (raw === '' || !Number.isFinite(next) || next === old) { input.value = old; return; }
    if (next < 0) { input.value = old; setSaveError('Enter zero or more.'); return; }
    setSaveError('');
    try {
      await change(() => correctWasteRecord(record.id, key === 'quantity' ? { quantity: next } : { purchase_cost_per_unit: next }));
    } catch (failure) {
      input.value = old;
      setSaveError(failure.message);
      retry();
    }
  };
  const fieldKeys = (record, key) => (event) => {
    if (event.key === '-') event.preventDefault();
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') { event.currentTarget.value = record[key]; event.currentTarget.blur(); }
  };

  let body;
  if (!report) {
    body = <>
      {loading && !error && <Callout><span role="status">Loading the cost and savings report…</span></Callout>}
      {error && <><Callout tone="warning">{error}</Callout><div><button type="button" className="iv-btn is-outline" onClick={retry}>Try again</button></div></>}
    </>;
  } else {
    const reasons = [...report.by_reason].filter((entry) => entry.cost > 0).sort((a, b) => b.cost - a.cost);
    const fix = buildFixList(report, itemsById);
    const fixMax = fix[0]?.total || 1;
    const records = [...report.records].sort((a, b) => b.waste_date.localeCompare(a.waste_date) || b.id - a.id);
    const visible = allRecords ? records : records.slice(0, RECORD_STEP);
    const inlineCard = !isWide && <div className="iv-card is-inline iv-cost-card"><CostCard cost={cost} itemsById={itemsById} allRisk={allRisk} onToggleRisk={() => setAllRisk((open) => !open)} /></div>;

    body = <div className={stale ? 'iv-cost-body is-stale' : 'iv-cost-body'}>
      {error && <div className="iv-cost-alert"><Callout tone="warning">Could not refresh the report: {error}</Callout><button type="button" className="iv-btn is-outline" onClick={retry}>Try again</button></div>}
      <div className="iv-cost-top">
        <section aria-labelledby="iv-why-h">
          <h2 id="iv-why-h">Why food was wasted</h2>
          {reasons.length === 0 ? <p className="iv-cost-none">No waste has been recorded in this period.</p> : <>
            <div className="iv-why-bar" aria-hidden="true" style={{ gridTemplateColumns: reasons.map((entry) => `minmax(6px, ${entry.cost}fr)`).join(' ') }}>
              {reasons.map((entry) => <span key={entry.reason} style={{ background: reasonColour(entry.reason) }} />)}
            </div>
            <ul className="iv-why-list">
              {reasons.map((entry) => <li key={entry.reason}>
                <i style={{ background: reasonColour(entry.reason) }} aria-hidden="true" />
                <span className="iv-why-name">{reasonLabel(entry.reason)}</span>
                <span className="iv-why-pct">{entry.share_percent.toFixed(1)}%</span>
                <strong>{formatLKR(entry.cost)}</strong>
              </li>)}
            </ul>
          </>}
        </section>

        <section aria-labelledby="iv-fix-h">
          <h2 id="iv-fix-h">Fix these first</h2>
          {fix.length === 0 ? <p className="iv-cost-none">Nothing has been lost or is at risk, so there is nothing to fix.</p> : <>
            <ul className="iv-fix-legend" aria-hidden="true"><li><i style={{ background: 'var(--iv-red)' }} />Already lost</li><li><i style={{ background: 'var(--iv-yellow)' }} />Still at risk</li></ul>
            <ul className="iv-fix-list">
              {fix.map((entry) => <li key={entry.id}>
                <div className="iv-fix-head">
                  <strong>{entry.name}</strong>
                  <span>{[entry.lost > 0 && `${formatLKR(entry.lost)} lost`, entry.risk > 0 && `${formatLKR(entry.risk)} at risk`].filter(Boolean).join(', ')}</span>
                </div>
                <div className="iv-fix-bar" style={{ width: `${(entry.total / fixMax) * 100}%`, gridTemplateColumns: [entry.lost > 0 && `${entry.lost}fr`, entry.risk > 0 && `${entry.risk}fr`].filter(Boolean).join(' ') }} aria-hidden="true">
                  {entry.lost > 0 && <span style={{ background: 'var(--iv-red)' }} />}
                  {entry.risk > 0 && <span style={{ background: 'var(--iv-yellow)' }} />}
                </div>
              </li>)}
            </ul>
          </>}
        </section>
      </div>

      {inlineCard}

      <section className="iv-records" aria-labelledby="iv-rec-h">
        <div className="iv-rec-head">
          <h2 id="iv-rec-h">Waste records</h2>
          <p>Correct a quantity or cost and the totals update</p>
        </div>
        {saveError && <div className="iv-cost-alert" role="alert"><Callout tone="error">{saveError}</Callout></div>}
        {records.length === 0 ? <p className="iv-cost-none">No waste has been recorded in this period.</p> : <>
          <table className="iv-rec-table">
            <caption className="iv-sr">Waste records, newest first</caption>
            <colgroup><col /><col className="c-wasted" /><col className="c-cost" /><col className="c-reason" /><col className="c-loss" /></colgroup>
            <thead><tr><th scope="col">Item</th><th scope="col">Wasted</th><th scope="col">Unit cost</th><th scope="col">Reason</th><th scope="col" className="is-end">Loss</th></tr></thead>
            <tbody>
              {visible.map((record) => <tr key={record.id}>
                <td className="iv-rec-item"><strong>{record.ingredient_name}</strong><span>{shortDate(record.waste_date)}</span></td>
                <td className="iv-rec-wasted">
                  <label><span className="iv-rec-label">Wasted</span>
                    <span className="iv-unit-field iv-rec-qty">
                      <input type="number" inputMode="decimal" min="0" step="any" key={`${record.id}-q-${record.quantity}`} defaultValue={record.quantity} aria-label={`Quantity wasted for ${record.ingredient_name}`} onKeyDown={fieldKeys(record, 'quantity')} onBlur={(event) => commitRecord(record, 'quantity', event.target)} />
                      <span>{unitText(record.unit, record.quantity)}</span>
                    </span>
                  </label>
                </td>
                <td className="iv-rec-cost">
                  <label><span className="iv-rec-label">Unit cost</span>
                    <span className="iv-money-field">
                      <span>Rs.</span>
                      <input type="number" inputMode="decimal" min="0" step="any" key={`${record.id}-c-${record.purchase_cost_per_unit}`} defaultValue={record.purchase_cost_per_unit} aria-label={`Unit cost for ${record.ingredient_name}`} onKeyDown={fieldKeys(record, 'purchase_cost_per_unit')} onBlur={(event) => commitRecord(record, 'purchase_cost_per_unit', event.target)} />
                    </span>
                  </label>
                </td>
                <td className="iv-rec-reason">{reasonLabel(record.reason)}</td>
                <td className="iv-rec-loss"><strong>{formatLKR(record.loss)}</strong></td>
              </tr>)}
            </tbody>
          </table>
          <div className="iv-rec-foot">
            {records.length > RECORD_STEP && <button type="button" className="iv-btn is-outline" aria-expanded={allRecords} onClick={() => setAllRecords((open) => !open)}>{allRecords ? 'Show fewer' : `Show all ${records.length} records`}</button>}
            <p className="iv-rec-total">Total {formatLKR(report.recorded_waste_cost)}</p>
          </div>
        </>}
      </section>
    </div>;
  }

  return <>
    <div className="iv-content is-risk iv-cost" role="tabpanel" id="iv-panel-cost" aria-labelledby="iv-tab-cost" hidden={!active}>{body}</div>
    {isWide && report && <aside className="iv-card-col" hidden={!active} aria-label="What could you save"><div className={`iv-card${stale ? ' is-stale' : ''}`}><CostCard cost={cost} itemsById={itemsById} allRisk={allRisk} onToggleRisk={() => setAllRisk((open) => !open)} /></div></aside>}
  </>;
}


/* ------------------------------------------------------------------- page */
export default function InventoryRiskPage({ selectedDate, setSelectedDate, user, onLogout, onOpenForecast, onOpenSurplus }) {
  const [tab, setTab] = useState('risk');
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [version, setVersion] = useState(0);
  const [dishState, setDishState] = useState({ list: [], loading: true, error: '' });
  const [cookDishId, setCookDishId] = useState(null);
  const [cookPortions, setCookPortions] = useState('10');
  const [cookOverrides, setCookOverrides] = useState({});
  const [cookMessage, setCookMessage] = useState('');
  const [cookError, setCookError] = useState('');
  const [cookBusy, setCookBusy] = useState(false);
  const [cookCardOpen, setCookCardOpen] = useState(false);
  const cookingRef = useRef(false);
  const visited = useRef(new Set(['risk']));
  const tabRefs = useRef({});
  const isWide = useMediaQuery('(min-width: 1200px)');
  visited.current.add(tab);

  const load = useCallback(async () => {
    try {
      setOverview(await fetchInventory());
      setLoadError('');
    } catch (failure) {
      setLoadError(failure.message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // The AI chances are read after the inventory and again after every stock change (each gives a new overview).
  const [waste, setWaste] = useState({ data: null, failed: false });
  useEffect(() => {
    if (!overview) return undefined;
    let cancelled = false;
    fetchWasteRisk()
      .then((data) => { if (!cancelled) setWaste({ data, failed: false }); })
      .catch(() => { if (!cancelled) setWaste({ data: null, failed: true }); });
    return () => { cancelled = true; };
  }, [overview]);
  const ai = useMemo(() => ({ ...waste, byBatch: new Map((waste.data?.batches ?? []).map((row) => [row.batch_id, row])) }), [waste]);

  // Runs a change on the server, then re-reads stock so every figure on the page comes from the database.
  const change = useCallback(async (action) => {
    const result = await action();
    await load();
    setVersion((current) => current + 1);
    return result;
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    fetchInventoryDishes()
      .then((list) => { if (!cancelled) setDishState({ list, loading: false, error: '' }); })
      .catch((failure) => { if (!cancelled) setDishState((previous) => ({ ...previous, loading: false, error: failure.message })); });
    return () => { cancelled = true; };
  }, [version]);

  useEffect(() => { if (isWide) setCookCardOpen(false); }, [isWide]);

  // The dish, portions and edited amounts live here so the hero, the dish rings and the card always agree.
  const itemsById = useMemo(() => (overview ? new Map(overview.items.map((item) => [item.id, item])) : null), [overview]);
  const dishInfos = useMemo(() => buildDishInfos(dishState.list, itemsById), [dishState.list, itemsById]);
  const activeDish = dishInfos.find((info) => info.dish.id === cookDishId) ?? dishInfos[0];
  const cookPortionCount = Math.max(0, Math.floor(Number(cookPortions)) || 0);
  const clearCookNotes = () => { setCookMessage(''); setCookError(''); };
  const cook = {
    portions: cookPortions,
    overrides: cookOverrides,
    message: cookMessage,
    error: cookError,
    busy: cookBusy,
    cardOpen: cookCardOpen,
    chooseDish: (id) => {
      if (id !== activeDish?.dish.id) { setCookOverrides({}); clearCookNotes(); }
      setCookDishId(id);
    },
    setPortions: (value) => { setCookPortions(value); setCookOverrides({}); clearCookNotes(); },
    setOverride: (id, value) => { setCookOverrides((previous) => ({ ...previous, [id]: value })); clearCookNotes(); },
    resetOverrides: () => { setCookOverrides({}); clearCookNotes(); },
    openCard: () => setCookCardOpen(true),
    closeCard: () => setCookCardOpen(false),
    run: async (info, lines, portionCount) => {
      if (cookingRef.current) return;
      cookingRef.current = true;
      setCookBusy(true);
      clearCookNotes();
      try {
        const result = await change(() => cookInventoryDish(info.dish.id, { portions: portionCount, quantities: lines.map((line) => ({ ingredient_id: line.id, quantity: line.needed })) }));
        setCookMessage(`${portionCount} × ${result.dish_name} cooked. ${result.usage.map((entry) => `${entry.ingredient_name} ${round(entry.stock_before)} → ${round(entry.stock_after)} ${entry.unit}`).join(' · ')}`);
        setCookOverrides({});
      } catch (failure) {
        setCookError(failure.message);
      } finally {
        cookingRef.current = false;
        setCookBusy(false);
      }
    },
  };
  const cookHeroOn = tab === 'cook' && Boolean(activeDish?.cap);
  const planHeroOn = tab === 'plan';
  const costHeroOn = tab === 'cost';
  const heroOverridden = cookHeroOn || planHeroOn || costHeroOn;
  const cost = useCostReport(version, visited.current.has('cost'));
  const ownDishes = useMemo(() => dishInfos.map(({ dish, needs }) => ({ name: dish.name, needs })), [dishInfos]);
  const planner = usePlanner(selectedDate, visited.current.has('plan'), setSelectedDate, { items: overview?.items ?? null, error: loadError, dishes: ownDishes, dishesLoading: dishState.loading, dishesError: dishState.list.length === 0 ? dishState.error : '' });
  const runPlan = async () => {
    const ok = await planner.update();
    if (ok && !isWide) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.requestAnimationFrame(() => document.getElementById('iv-plan-card')?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }));
    }
  };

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

  return <div className={`iv-page${(tab === 'risk' || tab === 'cook' || tab === 'plan' || tab === 'cost') && isWide ? ' has-card' : ''}`}>
    <div className="iv-forest" aria-hidden="true" />

    <header className="iv-header">
      <div className="iv-brand"><img src="/smartplate-logo.svg" alt="" width="36" height="36" /><span>SmartPlate</span></div>
      <nav className="iv-nav" aria-label="Main components">
        <button type="button" className="iv-nav-link" onClick={onOpenForecast}>Demand forecast</button>
        <button type="button" className="iv-nav-link is-active" aria-current="page">Inventory</button>
        <button type="button" className="iv-nav-link" onClick={onOpenSurplus}>Bidding</button>
      </nav>
      <div className="iv-user">
        <span className="iv-avatar" aria-hidden="true">{initialsOf(name)}</span>
        <span className="iv-user-name">{name}</span>
        <button type="button" className="iv-logout" onClick={onLogout} aria-label="Log out" title="Log out"><LogOut size={19} aria-hidden="true" /></button>
      </div>
    </header>

    <section className="iv-hero-wrap" aria-label="Inventory summary">
      <div className="iv-hero-stack">
        <div className={heroOverridden ? 'is-off' : undefined} aria-hidden={heroOverridden || undefined}><Hero overview={overview} loading={loading} loadError={loadError} /></div>
        {cookHeroOn && <CookHero info={activeDish} portionCount={cookPortionCount} onPortions={cook.setPortions} />}
        {planHeroOn && <PlanHero planner={planner} onUpdate={runPlan} />}
        {costHeroOn && <CostHero cost={cost} />}
      </div>
    </section>

    <div className="iv-tabs" role="tablist" aria-label="Inventory sections" onKeyDown={onTabKeyDown}>
      {TABS.map((entry) => <button type="button" key={entry.id} id={`iv-tab-${entry.id}`} ref={(node) => { tabRefs.current[entry.id] = node; }} role="tab" aria-selected={tab === entry.id} aria-controls={`iv-panel-${entry.id}`} tabIndex={tab === entry.id ? 0 : -1} className={`iv-tab${tab === entry.id ? ' is-active' : ''}`} onClick={() => goTo(entry.id)}>{entry.label}</button>)}
    </div>

    {(loading || loadError) && <div className="iv-status">
      {loading && !loadError && !overview && <Callout><span role="status">Loading inventory…</span></Callout>}
      {loadError && <><Callout tone="warning">{overview ? `Could not refresh the inventory: ${loadError}` : `Could not load the inventory: ${loadError}`}</Callout><div><button type="button" className="iv-btn is-outline" onClick={() => { setLoading(true); load(); }}>Try again</button></div></>}
    </div>}

    {overview && <RiskTab active={tab === 'risk'} isWide={isWide} overview={overview} ai={ai} change={change} dishState={dishState} onOpenCook={(dishId) => { cook.chooseDish(dishId); if (!isWide) setCookCardOpen(true); goTo('cook', { focus: true }); }} onOpenCost={() => goTo('cost', { focus: true })} />}

    {visited.current.has('cook') && <CookTab active={tab === 'cook'} isWide={isWide} dishState={dishState} infos={dishInfos} activeInfo={activeDish} itemsById={itemsById} portionCount={cookPortionCount} cook={cook} />}
    {visited.current.has('plan') && <StockPlannerPanel planner={planner} active={tab === 'plan'} isWide={isWide} onUpdate={runPlan} />}
    {visited.current.has('cost') && <CostTab active={tab === 'cost'} isWide={isWide} cost={cost} itemsById={itemsById} change={change} />}
  </div>;
}
