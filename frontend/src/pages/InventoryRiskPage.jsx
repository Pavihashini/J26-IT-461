import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, CalendarClock, CheckCircle2, ChefHat, CircleDollarSign, ClipboardList, Coins, Info, Package, PackageX, Pencil, Plus, Search, ShieldAlert, ShoppingCart, Trash2, TrendingDown, Truck, Wallet, X } from 'lucide-react';
import { isoDaysFromNow } from '../data/mockData.js';
import { addInventoryDelivery, cookInventoryDish, correctInventoryBatch, correctWasteRecord, createInventoryItem, fetchCostSavings, fetchInventory, fetchInventoryDishes, recordInventoryWaste, removeInventoryItem, updateInventoryItem } from '../services/api.js';
import { formatDate, formatLKR } from '../utils.js';
import StockPlannerPanel from '../components/StockPlannerPanel.jsx';
import { Notice, PageHeading, Panel, StatCard, StatusBadge } from '../components/Shared.jsx';

const riskTone = (risk) => risk === 'High' ? 'red' : risk === 'Medium' ? 'orange' : 'green';
const periodOptions = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: '7 days' },
  { id: 'month', label: '30 days' },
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
const expiryText = (days) => days === null || days === undefined ? '—' : days < 0 ? `Expired ${-days} day${days === -1 ? '' : 's'} ago` : days === 0 ? 'Today' : `${days} day${days === 1 ? '' : 's'}`;
const isUnderstock = (item) => item.flags.includes('Understock') || item.flags.includes('Out of stock');
const statusTone = (item) => item.flags.includes('Expired stock') ? 'red' : isUnderstock(item) ? 'blue' : riskTone(item.risk_level);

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

function FormError({ message }) {
  return message ? <p className="add-item-error" role="alert">{message}</p> : null;
}

const emptyItemForm = { name: '', unit: 'kg', expectedUse: '', stock: '', costPerUnit: '', expiryInDays: '' };

function ItemForm({ initial, onSave, onClose }) {
  const isEditing = Boolean(initial);
  const hasBatches = isEditing && initial.batches.length > 0;
  const [form, setForm] = useState(initial ? { ...emptyItemForm, name: initial.name, unit: initial.unit, expectedUse: initial.expected_weekly_usage } : emptyItemForm);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (!form.name.trim()) return setError('Enter an item name.');
    if (form.expectedUse === '' || Number(form.expectedUse) < 0) return setError('Enter the expected use for 7 days (0 or more).');
    const stock = Number(form.stock) || 0;
    if (!isEditing && stock > 0 && (form.costPerUnit === '' || form.expiryInDays === '')) return setError('For opening stock, fill in the unit cost and days to expiry.');
    setBusy(true);
    setError('');
    try {
      await onSave({ name: form.name.trim(), unit: form.unit, expected_weekly_usage: Number(form.expectedUse), stock, costPerUnit: Number(form.costPerUnit) || 0, expiryInDays: Math.round(Number(form.expiryInDays) || 0) });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return <form className="add-item-form" onSubmit={submit}>
    <div className="add-item-head"><strong>{isEditing ? `Edit ${initial.name}` : 'Add inventory item'}</strong><button type="button" className="add-item-close" onClick={onClose} aria-label="Close form"><X size={16} /></button></div>
    <div className="add-item-grid">
      <label className="wide"><span>Item name</span><input type="text" value={form.name} onChange={set('name')} placeholder="e.g. Green chilli" autoFocus /></label>
      <label><span>Unit</span><select value={form.unit} onChange={set('unit')} disabled={hasBatches} title={hasBatches ? 'The unit cannot change once stock has been added' : undefined}>{UNIT_OPTIONS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select></label>
      <label><span>Expected use / 7d</span><input type="number" min="0" step="any" value={form.expectedUse} onChange={set('expectedUse')} placeholder="0" /></label>
      {!isEditing && <>
        <label><span>Opening stock (optional)</span><input type="number" min="0" step="any" value={form.stock} onChange={set('stock')} placeholder="0" /></label>
        <label><span>Unit cost (LKR)</span><input type="number" min="0" step="any" value={form.costPerUnit} onChange={set('costPerUnit')} placeholder="0" /></label>
        <label><span>Days to expiry</span><input type="number" min="0" step="1" value={form.expiryInDays} onChange={set('expiryInDays')} placeholder="0" /></label>
      </>}
    </div>
    <FormError message={error} />
    <div className="add-item-actions"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary" disabled={busy}>{isEditing ? <><CheckCircle2 size={15} /> Save changes</> : <><Plus size={15} /> Add item</>}</button></div>
  </form>;
}

function DeliveryForm({ item, onSave, onClose }) {
  const [form, setForm] = useState({ quantity: '', cost: item.unit_cost || '', expiry: isoDaysFromNow(7), reference: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (!(Number(form.quantity) > 0)) return setError('Enter the quantity delivered.');
    if (form.cost === '' || Number(form.cost) < 0) return setError('Enter the purchase cost per unit.');
    if (!form.expiry) return setError('Choose the expiry date.');
    setBusy(true);
    setError('');
    try {
      await onSave({ quantity: Number(form.quantity), purchase_cost_per_unit: Number(form.cost), expiry_date: form.expiry, batch_reference: form.reference.trim() || null });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return <form className="add-item-form" onSubmit={submit}>
    <div className="add-item-head"><strong>Add delivery · {item.name}</strong><button type="button" className="add-item-close" onClick={onClose} aria-label="Close form"><X size={16} /></button></div>
    <div className="add-item-grid">
      <label><span>Quantity ({item.unit})</span><input type="number" min="0" step="any" value={form.quantity} onChange={set('quantity')} placeholder="0" autoFocus /></label>
      <label><span>Unit cost (LKR)</span><input type="number" min="0" step="any" value={form.cost} onChange={set('cost')} placeholder="0" /></label>
      <label><span>Expiry date</span><input type="date" value={form.expiry} onChange={set('expiry')} /></label>
      <label className="wide"><span>Batch reference (optional)</span><input type="text" maxLength={120} value={form.reference} onChange={set('reference')} placeholder="Supplier invoice or label" /></label>
    </div>
    <FormError message={error} />
    <div className="add-item-actions"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary" disabled={busy}><Truck size={15} /> Add delivery</button></div>
  </form>;
}

function BatchForm({ item, batch, onSave, onClose }) {
  const [form, setForm] = useState({ remaining: batch.quantity_remaining, expiry: batch.expiry_date, cost: batch.purchase_cost_per_unit, reference: batch.batch_reference || '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.value }));
  const submit = async (event) => {
    event.preventDefault();
    if (form.remaining === '' || Number(form.remaining) < 0) return setError('Enter the quantity remaining (0 or more).');
    if (Number(form.remaining) > batch.quantity_received) return setError(`Only ${batch.quantity_received} ${item.unit} was received in this batch. Use “Add delivery” for new stock.`);
    if (form.cost === '' || Number(form.cost) < 0) return setError('Enter the purchase cost per unit.');
    setBusy(true);
    setError('');
    try {
      await onSave({ quantity_remaining: Number(form.remaining), expiry_date: form.expiry, purchase_cost_per_unit: Number(form.cost), batch_reference: form.reference.trim() });
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return <form className="add-item-form" onSubmit={submit}>
    <div className="add-item-head"><strong>Correct batch · {item.name}</strong><button type="button" className="add-item-close" onClick={onClose} aria-label="Close form"><X size={16} /></button></div>
    <div className="add-item-grid">
      <label><span>Remaining ({item.unit})</span><input type="number" min="0" step="any" value={form.remaining} onChange={set('remaining')} autoFocus /></label>
      <label><span>Expiry date</span><input type="date" value={form.expiry} onChange={set('expiry')} /></label>
      <label><span>Unit cost (LKR)</span><input type="number" min="0" step="any" value={form.cost} onChange={set('cost')} /></label>
      <label className="wide"><span>Batch reference</span><input type="text" maxLength={120} value={form.reference} onChange={set('reference')} /></label>
    </div>
    <p className="waste-form-hint">{batch.quantity_received} {item.unit} was received on {formatDate(batch.received_date)}. Remaining stock cannot be more than that.</p>
    <FormError message={error} />
    <div className="add-item-actions"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary" disabled={busy}><CheckCircle2 size={15} /> Save batch</button></div>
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
  return <form className="add-item-form waste-form" onSubmit={submit}>
    <div className="add-item-head"><strong>Record waste · {item.name}</strong><button type="button" className="add-item-close" onClick={onClose} aria-label="Close form"><X size={16} /></button></div>
    <div className="add-item-grid">
      <label><span>Quantity wasted ({item.unit})</span><input type="number" min="0" step="any" value={quantity} onChange={(event) => { setQuantity(event.target.value); setError(''); }} placeholder="0" autoFocus /></label>
      <label><span>Reason</span><select value={reason} onChange={(event) => setReason(event.target.value)}>{WASTE_REASONS.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}</select></label>
      <label><span>Estimated loss</span><input type="text" readOnly value={formatLKR(estimateLoss(item, Math.max(0, amount || 0), chosen?.id))} /></label>
      <label className="wide"><span>Take from</span><select value={batchId} onChange={(event) => setBatchId(event.target.value)}>
        <option value="">First-expiring batch first (automatic)</option>
        {item.batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.batch_reference || `Batch #${batch.id}`} · expires {formatDate(batch.expiry_date)} · {batch.quantity_remaining} {item.unit} left</option>)}
      </select></label>
    </div>
    <p className="waste-form-hint">Current stock {round(item.stock)} {item.unit} → {round(Math.max(0, item.stock - (amount || 0)))} {item.unit}. A record is added to Cost &amp; savings using today’s date.</p>
    <FormError message={error} />
    <div className="add-item-actions"><button type="button" className="button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button-primary" disabled={busy}><PackageX size={15} /> Record waste</button></div>
  </form>;
}

// Cooking a dish deducts its recipe ingredients (per portion x portions) from unexpired stock, first-expiring batch first.
function CookDishPanel({ items, version, onCook }) {
  const [dishes, setDishes] = useState([]);
  const [dishState, setDishState] = useState({ loading: true, error: '' });
  const [dishId, setDishId] = useState(null);
  const [portions, setPortions] = useState('10');
  const [overrides, setOverrides] = useState({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchInventoryDishes()
      .then((list) => { if (!cancelled) { setDishes(list); setDishId((current) => current ?? list[0]?.id ?? null); setDishState({ loading: false, error: '' }); } })
      .catch((failure) => { if (!cancelled) setDishState({ loading: false, error: failure.message }); });
    return () => { cancelled = true; };
  }, [version]);

  const dish = dishes.find((entry) => entry.id === dishId);
  const portionCount = Math.max(0, Number(portions) || 0);
  const lines = (dish?.recipe || []).map((line) => {
    const item = line.ingredient_active ? items.find((entry) => entry.id === line.ingredient_id) : undefined;
    const raw = overrides[line.ingredient_id];
    const needed = raw !== undefined ? Math.max(0, Number(raw) || 0) : round(convertUnit(line.quantity_per_portion * portionCount, line.unit, line.ingredient_unit));
    const usable = item ? round(item.batches.filter((batch) => !batch.expired).reduce((sum, batch) => sum + batch.quantity_remaining, 0)) : 0;
    return { ...line, item, needed, usable, input: raw !== undefined ? raw : String(needed) };
  });
  const missing = lines.filter((line) => !line.item);
  const short = lines.filter((line) => line.item && line.needed > line.usable);
  const canCook = !busy && portionCount > 0 && missing.length === 0 && short.length === 0 && lines.some((line) => line.needed > 0);

  const reset = () => { setOverrides({}); setMessage(''); setError(''); };
  const cook = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await onCook(dish.id, { portions: portionCount, quantities: lines.map((line) => ({ ingredient_id: line.ingredient_id, quantity: line.needed })) });
      setMessage(`${portionCount} × ${result.dish_name} cooked. ${result.usage.map((entry) => `${entry.ingredient_name} ${round(entry.stock_before)} → ${round(entry.stock_after)} ${entry.unit}`).join(' · ')}`);
      setOverrides({});
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  };

  return <Panel title="Cook a dish · auto-update stock" subtitle="Choose a dish and the number of portions. The recipe quantities are deducted from unexpired stock, first-expiring batch first.">
    {dishState.error && <Notice tone="warning">{dishState.error}</Notice>}
    {!dishState.loading && !dishState.error && dishes.length === 0 && <Notice>No dishes are set up yet. Load the demo dishes with “python seed_inventory.py”.</Notice>}
    {dish && <>
      <div className="cook-controls">
        <label><span>Dish</span><select value={dishId} onChange={(event) => { setDishId(Number(event.target.value)); reset(); }}>{dishes.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
        <label><span>Portions</span><input type="number" min="1" step="1" value={portions} onChange={(event) => { setPortions(event.target.value); setOverrides({}); setMessage(''); setError(''); }} /></label>
        <button type="button" className="button-primary" disabled={!canCook} onClick={cook}><ChefHat size={15} /> Cook &amp; deduct stock</button>
      </div>
      <div className="table-wrap">
        <table className="cook-table">
          <thead><tr><th>Ingredient</th><th>Needed (editable)</th><th>Unexpired stock</th><th>After cooking</th></tr></thead>
          <tbody>{lines.map((line) => {
            const after = line.item ? round(line.usable - line.needed) : null;
            const isShort = line.item && after < 0;
            const expiredStock = line.item ? round(line.item.stock - line.usable) : 0;
            return <tr key={line.ingredient_id}>
              <td><div className="table-primary">{line.ingredient_name}</div>{!line.item && <div className="table-secondary">Not in the inventory list</div>}</td>
              <td><input className="model-lag-input" type="number" min="0" step="any" aria-label={`Quantity of ${line.ingredient_name} needed`} value={line.input} onChange={(event) => { setOverrides((previous) => ({ ...previous, [line.ingredient_id]: event.target.value })); setMessage(''); setError(''); }} /> <span className="muted">{line.ingredient_unit}</span></td>
              <td>{line.item ? <>{line.usable} <span className="muted">{line.ingredient_unit}</span>{expiredStock > 0 && <div className="table-secondary">+ {expiredStock} expired, not used</div>}</> : '—'}</td>
              <td>{line.item ? <strong className={isShort ? 'cook-short' : ''}>{isShort ? `Short by ${round(-after)}` : after} <span className="muted">{line.ingredient_unit}</span></strong> : '—'}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      {missing.length > 0 && <Notice tone="warning">{missing.map((line) => line.ingredient_name).join(', ')} {missing.length === 1 ? 'is' : 'are'} not in the inventory list, so this dish cannot be cooked until {missing.length === 1 ? 'it is' : 'they are'} added again.</Notice>}
      {short.length > 0 && <Notice tone="warning">Not enough unexpired stock for {short.map((line) => line.ingredient_name).join(', ')}. Lower the portions or restock first.</Notice>}
      {error && <Notice tone="warning">{error}</Notice>}
      {message && <Notice>{message}</Notice>}
    </>}
  </Panel>;
}

function BarLine({ label, value, max, valueLabel, subLabel }) {
  const width = max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0;
  return <div className="horizontal-bar-row">
    <div className="horizontal-bar-label"><strong>{label}</strong>{subLabel && <span>{subLabel}</span>}</div>
    <div className="horizontal-bar-track"><div className="horizontal-bar-fill" style={{ width: `${width}%` }} /></div>
    <div className="horizontal-bar-value">{valueLabel}</div>
  </div>;
}

function RiskOverview({ onOpenFinancials, overview, version, change }) {
  const { items, summary } = overview;
  const [wastingId, setWastingId] = useState(null);
  const [deliveryId, setDeliveryId] = useState(null);
  const [batchEdit, setBatchEdit] = useState(null);
  const [wasteNotice, setWasteNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [query, setQuery] = useState('');
  const [riskFilter, setRiskFilter] = useState('All');
  const [sortKey, setSortKey] = useState('default');
  const filtersActive = query.trim() !== '' || riskFilter !== 'All' || sortKey !== 'default';
  const visibleItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const sorters = {
      risk: (a, b) => b.risk_score - a.risk_score,
      expiry: (a, b) => (a.days_to_expiry ?? Infinity) - (b.days_to_expiry ?? Infinity),
      name: (a, b) => a.name.localeCompare(b.name),
      stock: (a, b) => a.stock - b.stock,
    };
    const matches = items.filter((item) => (riskFilter === 'All' || item.risk_level === riskFilter) && (!needle || item.name.toLowerCase().includes(needle)));
    return sorters[sortKey] ? [...matches].sort(sorters[sortKey]) : matches;
  }, [items, query, riskFilter, sortKey]);
  const clearFilters = () => { setQuery(''); setRiskFilter('All'); setSortKey('default'); };
  const wastingItem = items.find((item) => item.id === wastingId);
  const deliveryItem = items.find((item) => item.id === deliveryId);
  const editingItem = items.find((item) => item.id === editingId);
  const closeForms = () => { setShowForm(false); setEditingId(null); setWastingId(null); setDeliveryId(null); setBatchEdit(null); };
  const openForm = (apply) => { closeForms(); setWasteNotice(''); setActionError(''); apply(); };
  const selected = items.find((item) => item.id === selectedId) || [...items].sort((a, b) => b.risk_score - a.risk_score)[0];
  const batchItem = batchEdit ? items.find((item) => item.id === batchEdit.itemId) : null;
  const batchBeingEdited = batchItem?.batches.find((batch) => batch.id === batchEdit.batchId);

  const attempt = async (action) => {
    setActionError('');
    try { await action(); } catch (failure) { setActionError(failure.message); }
  };
  const saveItem = async (values) => {
    if (editingItem) {
      const changes = { name: values.name, expected_weekly_usage: values.expected_weekly_usage };
      if (editingItem.batches.length === 0 && values.unit !== editingItem.unit) changes.unit = values.unit;
      await change(() => updateInventoryItem(editingItem.id, changes));
      setSelectedId(editingItem.id);
    } else {
      const created = await change(() => createInventoryItem({
        name: values.name,
        unit: values.unit,
        expected_weekly_usage: values.expected_weekly_usage,
        initial_delivery: values.stock > 0 ? { quantity: values.stock, purchase_cost_per_unit: values.costPerUnit, expiry_date: isoDaysFromNow(values.expiryInDays) } : null,
      }));
      setSelectedId(created.id);
    }
    closeForms();
  };
  const commitStock = (item, value) => {
    const [batch] = item.batches;
    if (value === '' || !batch || item.batches.length !== 1 || Number(value) === batch.quantity_remaining) return;
    attempt(() => change(() => correctInventoryBatch(batch.id, { quantity_remaining: Math.max(0, Number(value) || 0) })));
  };
  const alertRows = useMemo(() => {
    const rows = [];
    items.forEach((item) => {
      if (item.flags.includes('Expired stock')) rows.push({ id: `${item.id}-expired`, item, type: 'Expired stock', message: 'Some stock is past its expiry date. Remove it and record it as waste.', tone: 'red' });
      else if (item.days_to_expiry !== null && item.days_to_expiry <= 3) rows.push({ id: `${item.id}-expiry`, item, type: 'Near expiry', message: `Expiry in ${item.days_to_expiry} day${item.days_to_expiry === 1 ? '' : 's'}; compare stock with expected use.`, tone: 'orange' });
      if (item.risk_score >= 70) rows.push({ id: `${item.id}-risk`, item, type: 'High waste risk', message: `Score ${item.risk_score}/100 from expiry, unused stock and recent waste.`, tone: 'red' });
      if (item.flags.includes('overstock')) rows.push({ id: `${item.id}-overstock`, item, type: 'Overstock', message: `${round(item.stock)} ${item.unit} on hand vs. ${round(item.expected_use_before_expiry)} ${item.unit} expected use before expiry.`, tone: 'orange' });
      if (isUnderstock(item)) rows.push({ id: `${item.id}-understock`, item, type: 'Understock', message: `Expected weekly use (${item.expected_weekly_usage} ${item.unit}) exceeds stock (${round(item.stock)} ${item.unit}).`, tone: 'blue' });
    });
    return rows;
  }, [items]);

  return <div className="page-stack">
    <div className="subnav-row">
      <div className="subnav-title"><span className="subnav-icon"><ShieldAlert size={17} /></span><div><strong>Inventory risk overview</strong><span>Stock · expiry · demand · historical waste</span></div></div>
      <button className="button-secondary" type="button" onClick={onOpenFinancials}><CircleDollarSign size={16} /> Open cost &amp; savings <ArrowUpRight size={15} /></button>
    </div>

    <div className="stats-grid four">
      <StatCard label="High-risk ingredients" value={summary.high_count} detail="Require preventive action" icon={AlertTriangle} tone="red" />
      <StatCard label="Medium risk" value={summary.medium_count} detail="Monitor stock and usage" icon={CalendarClock} tone="orange" />
      <StatCard label="Understock alerts" value={summary.understock_count} detail="May affect forecast demand" icon={ShoppingCart} tone="blue" />
      <StatCard label="Inventory value at risk" value={formatLKR(summary.value_at_risk, { compact: true })} detail="Estimated unused or expired stock value" icon={Wallet} tone="purple" />
    </div>

    <Panel className="process-panel" title="Waste-risk detection flow" subtitle="Each stock batch is scored from its expiry date, the share expected to go unused, and recent waste.">
      <div className="formula-flow">
        <span><Package size={15} /> Stock level</span><b>+</b><span><CalendarClock size={15} /> Expiry date</span><b>+</b><span><ClipboardList size={15} /> Expected use</span><b>+</b><span><TrendingDown size={15} /> Recent waste</span><b>→</b><span className="formula-result"><ShieldAlert size={15} /> Risk score &amp; action</span>
      </div>
    </Panel>

    <Panel title="Ingredient inventory" subtitle="Select an ingredient to see the factors behind its risk score and its stock batches." action={<div className="inventory-actions"><span className="micro-tag">Rule-based scores · 0–100</span><button type="button" className="button-primary" onClick={() => openForm(() => setShowForm(true))}><Plus size={15} /> Add item</button></div>}>
      {actionError && <Notice tone="warning">{actionError}</Notice>}
      {(showForm || editingItem) && <ItemForm key={editingItem?.id ?? 'new'} initial={editingItem} onClose={closeForms} onSave={saveItem} />}
      {wastingItem && <WasteForm key={wastingItem.id} item={wastingItem} onClose={closeForms} onSave={async (payload) => {
        const result = await change(() => recordInventoryWaste(payload));
        const lost = result.records.reduce((sum, record) => sum + record.loss, 0);
        const quantity = result.records.reduce((sum, record) => sum + record.quantity, 0);
        setWasteNotice(`Recorded ${round(quantity)} ${wastingItem.unit} of ${wastingItem.name} as ${reasonLabel(payload.reason).toLowerCase()} (${formatLKR(lost)}). Stock reduced and the record was added to Cost & savings.`);
        closeForms();
      }} />}
      {deliveryItem && <DeliveryForm key={deliveryItem.id} item={deliveryItem} onClose={closeForms} onSave={async (payload) => { await change(() => addInventoryDelivery(deliveryItem.id, payload)); setSelectedId(deliveryItem.id); closeForms(); }} />}
      {batchBeingEdited && <BatchForm key={batchBeingEdited.id} item={batchItem} batch={batchBeingEdited} onClose={closeForms} onSave={async (payload) => { await change(() => correctInventoryBatch(batchBeingEdited.id, payload)); closeForms(); }} />}
      {wasteNotice && <div className="waste-notice"><Notice>{wasteNotice}</Notice><button type="button" className="inventory-clear" onClick={() => { setWasteNotice(''); onOpenFinancials(); }}>View in Cost &amp; savings</button></div>}
      <div className="inventory-toolbar">
        <label className="inventory-search"><Search size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search ingredients…" aria-label="Search ingredients" /></label>
        <div className="risk-filter" role="group" aria-label="Filter by risk level">{['All', 'High', 'Medium', 'Low'].map((level) => <button type="button" key={level} className={`${riskFilter === level ? 'active' : ''} ${level.toLowerCase()}`} aria-pressed={riskFilter === level} onClick={() => setRiskFilter(level)}>{level}</button>)}</div>
        <label className="inventory-sort"><span>Sort by</span><select value={sortKey} onChange={(event) => setSortKey(event.target.value)}>
          <option value="default">Default order</option>
          <option value="risk">Risk score (high → low)</option>
          <option value="expiry">Expiry (soonest first)</option>
          <option value="stock">Stock (low → high)</option>
          <option value="name">Name (A → Z)</option>
        </select></label>
        <span className="inventory-count">Showing {visibleItems.length} of {items.length}{filtersActive && <button type="button" className="inventory-clear" onClick={clearFilters}>Clear</button>}</span>
      </div>
      <div className="table-wrap">
        <table className="inventory-table">
          <thead><tr><th>Ingredient</th><th>Current stock</th><th>Expiry</th><th>Expected use / 7d</th><th>Waste risk</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{visibleItems.length === 0 && <tr><td colSpan={7} className="inventory-empty">{items.length === 0 ? 'No inventory items yet. Use “Add item” to start tracking stock.' : 'No ingredients match your search or filter.'}</td></tr>}{visibleItems.map((item) => (
            <tr className={selected?.id === item.id ? 'selected-row' : ''} data-risk={item.risk_level} key={item.id} onClick={() => setSelectedId(item.id)} tabIndex={0} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') setSelectedId(item.id); }}>
              <td><div className="table-primary">{item.name}</div><div className="table-secondary">{item.stock > 0 ? `Unit cost ${formatLKR(item.unit_cost)} / ${item.unit}` : 'No stock recorded'}</div></td>
              <td>{item.batches.length === 1
                ? <input className="stock-quick-input" type="number" min="0" step="any" key={`${item.id}-${item.stock}`} defaultValue={item.stock} title="Type the amount left in this batch and press Enter" aria-label={`Current stock of ${item.name}`} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = item.stock; event.currentTarget.blur(); } }} onBlur={(event) => commitStock(item, event.target.value)} />
                : <strong>{round(item.stock)}</strong>} <span className="muted">{item.unit}</span>{item.batches.length > 1 && <div className="table-secondary">{item.batches.length} batches</div>}</td>
              <td><div className="table-primary">{expiryText(item.days_to_expiry)}</div><div className="table-secondary">{item.earliest_expiry_date ? `First batch · ${formatDate(item.earliest_expiry_date)}` : 'Remaining shelf life'}</div></td>
              <td>{item.expected_weekly_usage} <span className="muted">{item.unit}</span></td>
              <td><div className="risk-cell"><strong>{item.risk_score}</strong><div className="risk-meter"><span className={riskTone(item.risk_level)} style={{ width: `${item.risk_score}%` }} /></div><StatusBadge tone={riskTone(item.risk_level)}>{item.risk_level}</StatusBadge></div></td>
              <td><StatusBadge tone={statusTone({ ...item, risk: item.risk_level })}>{item.status}</StatusBadge></td>
              <td className="row-actions">
                <button type="button" className="edit-item" title={`Add delivery for ${item.name}`} aria-label={`Add delivery for ${item.name}`} onClick={(event) => { event.stopPropagation(); openForm(() => setDeliveryId(item.id)); }} onKeyDown={(event) => event.stopPropagation()}><Truck size={16} /></button>
                <button type="button" className="edit-item" title={`Edit ${item.name}`} aria-label={`Edit ${item.name}`} onClick={(event) => { event.stopPropagation(); openForm(() => setEditingId(item.id)); }} onKeyDown={(event) => event.stopPropagation()}><Pencil size={16} /></button>
                <button type="button" className="waste-item" title={`Record waste for ${item.name}`} aria-label={`Record waste for ${item.name}`} disabled={item.stock <= 0} onClick={(event) => { event.stopPropagation(); openForm(() => setWastingId(item.id)); }} onKeyDown={(event) => event.stopPropagation()}><PackageX size={16} /></button>
                <button type="button" className="delete-item" title={`Remove ${item.name}`} aria-label={`Remove ${item.name}`} onClick={(event) => { event.stopPropagation(); if (window.confirm(`Remove "${item.name}" from the inventory list? Its waste history is kept.`)) attempt(() => change(() => removeInventoryItem(item.id))); }} onKeyDown={(event) => event.stopPropagation()}><Trash2 size={16} /></button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </Panel>

    <CookDishPanel items={items} version={version} onCook={(dishId, payload) => change(() => cookInventoryDish(dishId, payload))} />

    {selected && <div className="two-column-grid">
      <Panel title={`${selected.name}: risk explanation`} subtitle="Why this item received its current classification.">
        <div className="selected-risk-score"><div className={`big-score ${riskTone(selected.risk_level)}`}>{selected.risk_score}<small>/100</small></div><div><StatusBadge tone={riskTone(selected.risk_level)}>{selected.risk_level} waste risk</StatusBadge><p>Rule-based score from the riskiest batch: expiry points, share expected to go unused, and recent waste. It is not a trained-model output.</p></div></div>
        <div className="factor-list">{selected.factors.map((factor, index) => <div className="factor-item" key={factor}><span>{String(index + 1).padStart(2, '0')}</span>{factor}</div>)}</div>
        <div className="risk-data-strip"><div><span>Current stock</span><strong>{round(selected.stock)} {selected.unit}</strong></div><div><span>Expected use / 7d</span><strong>{selected.expected_weekly_usage} {selected.unit}</strong></div><div><span>First expiry</span><strong>{expiryText(selected.days_to_expiry)}</strong></div></div>
      </Panel>
      <Panel title="Preventive recommendations" subtitle="Actions are derived from the stock batches shown for this item.">
        <div className="recommendation-list">
          <div className="recommendation-item"><span className="recommendation-icon red"><CalendarClock size={17} /></span><div><strong>{selected.days_to_expiry !== null && selected.days_to_expiry <= 3 ? `Prioritise ${selected.name}` : `Plan usage for ${selected.name}`}</strong><p>{selected.recommendation}</p></div></div>
          <div className="recommendation-item"><span className="recommendation-icon orange"><ShoppingCart size={17} /></span><div><strong>Align purchasing with demand</strong><p>Review current stock against the forecast before placing the next order.</p></div></div>
          <div className="recommendation-item"><span className="recommendation-icon green"><CheckCircle2 size={17} /></span><div><strong>Apply FEFO rotation</strong><p>Use first-expiring stock first and monitor repeated waste in the historical records.</p></div></div>
        </div>
      </Panel>
    </div>}

    {selected && <Panel title={`${selected.name}: stock batches`} subtitle="Each delivery is its own batch with its own expiry date and cost. Waste and cooking use the first-expiring batch first." action={<button type="button" className="button-secondary" onClick={() => openForm(() => setDeliveryId(selected.id))}><Truck size={15} /> Add delivery</button>}>
      {selected.batches.length === 0 ? <div className="empty-chart">No stock in any batch. Use “Add delivery” when new stock arrives.</div> : <div className="table-wrap">
        <table className="batch-table">
          <thead><tr><th>Batch</th><th>Expiry</th><th>Remaining</th><th>Unit cost</th><th>Risk</th><th>Value at risk</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{selected.batches.map((batch) => <tr key={batch.id} className={batch.expired ? 'batch-expired' : ''}>
            <td><div className="table-primary">{batch.batch_reference || `Batch #${batch.id}`}</div><div className="table-secondary">Received {formatDate(batch.received_date)}</div></td>
            <td><div className="table-primary">{formatDate(batch.expiry_date)}</div><div className="table-secondary">{batch.expired ? 'Expired' : expiryText(batch.days_to_expiry)}</div></td>
            <td>{round(batch.quantity_remaining)} <span className="muted">of {round(batch.quantity_received)} {selected.unit}</span></td>
            <td>{formatLKR(batch.purchase_cost_per_unit)}</td>
            <td><div className="risk-cell"><strong>{batch.risk_score}</strong><StatusBadge tone={riskTone(batch.risk_level)}>{batch.risk_level}</StatusBadge></div></td>
            <td>{formatLKR(batch.value_at_risk)}</td>
            <td className="row-actions"><button type="button" className="edit-item" title="Correct this batch" aria-label={`Correct batch ${batch.batch_reference || batch.id}`} onClick={() => openForm(() => setBatchEdit({ itemId: selected.id, batchId: batch.id }))}><Pencil size={16} /></button></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </Panel>}

    <Panel title="Generated inventory alerts" subtitle={`${alertRows.length} alerts across the current inventory records.`}>
      <div className="alert-list">
        {alertRows.length === 0 && <div className="empty-chart">No alerts right now.</div>}
        {alertRows.map((alert) => <button className="alert-row" key={alert.id} type="button" onClick={() => setSelectedId(alert.item.id)}>
          <span className={`alert-icon ${alert.tone}`}><AlertTriangle size={17} /></span>
          <span className="alert-content"><strong>{alert.type}: {alert.item.name}</strong><small>{alert.message}</small></span>
          <StatusBadge tone={alert.tone}>{alert.type}</StatusBadge>
          <ArrowUpRight size={15} className="alert-arrow" />
        </button>)}
      </div>
    </Panel>
    <Notice>Stock, expiry dates, costs and waste records are stored in the database. Risk scores are transparent rules (expiry, unused share, recent waste), not a trained model; the presentation describes a future rules + ML hybrid engine with SHAP/LIME explanations.</Notice>
  </div>;
}

function FinancialAnalysis({ version, change }) {
  const [period, setPeriod] = useState('month');
  const [reductionPercent, setReductionPercent] = useState(20);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchCostSavings(period)
      .then((data) => { if (!cancelled) { setReport(data); setError(''); } })
      .catch((failure) => { if (!cancelled) setError(failure.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [period, version, reload]);

  const commitRecord = async (record, key, value) => {
    if (value === '' || Number(value) === record[key]) return;
    setError('');
    try {
      await change(() => correctWasteRecord(record.id, key === 'quantity' ? { quantity: Number(value) } : { purchase_cost_per_unit: Number(value) }));
    } catch (failure) {
      setError(failure.message);
      setReload((count) => count + 1);
    }
  };

  const periodLabel = period === 'day' ? 'today' : period === 'week' ? 'the last 7 days' : 'the last 30 days';
  const periodSwitch = <div className="segmented-control" role="group" aria-label="Reporting period">{periodOptions.map((option) => <button key={option.id} className={period === option.id ? 'active' : ''} type="button" onClick={() => setPeriod(option.id)}>{option.label}</button>)}</div>;
  const heading = <div className="subnav-row">
    <div className="subnav-title"><span className="subnav-icon finance"><CircleDollarSign size={17} /></span><div><strong>AI cost &amp; savings calculator</strong><span>Financial view inside Component 2</span></div></div>
    {periodSwitch}
  </div>;

  if (!report) {
    return <div className="page-stack">
      {heading}
      {loading && !error && <Notice><span role="status">Loading the cost &amp; savings report…</span></Notice>}
      {error && <><Notice tone="warning">{error}</Notice><div><button type="button" className="button-secondary" onClick={() => setReload((count) => count + 1)}>Try again</button></div></>}
    </div>;
  }

  const totalCost = report.recorded_waste_cost;
  const potentialSavings = totalCost * (Number(reductionPercent) / 100);
  const byIngredient = report.by_ingredient;
  const byCategory = report.by_reason;
  const trend = report.trend;
  const maxCategory = Math.max(1, ...byCategory.map((row) => row.cost));
  const maxIngredient = Math.max(1, ...byIngredient.map((row) => row.cost));
  const maxTrend = Math.max(1, ...trend.map((row) => row.cost));

  return <div className="page-stack">
    {heading}
    {error && <Notice tone="warning">{error}</Notice>}
    {loading && <Notice><span role="status">Updating the report…</span></Notice>}

    <div className="stats-grid four finance-stats">
      <StatCard label="Recorded waste cost" value={formatLKR(totalCost, { compact: true })} detail={`Calculated from ${report.record_count} records · ${periodLabel}`} icon={CircleDollarSign} tone="red" />
      <StatCard label="Estimated potential savings" value={formatLKR(potentialSavings, { compact: true })} detail={`${reductionPercent}% illustrative reduction assumption`} icon={Coins} tone="green" />
      <StatCard label="Inventory value at risk" value={formatLKR(report.inventory_value_at_risk, { compact: true })} detail="Separate from waste already recorded" icon={ShieldAlert} tone="orange" />
      <StatCard label="Waste records" value={report.record_count} detail={`${report.quantity_wasted.toLocaleString('en-LK', { maximumFractionDigits: 2 })} total units / quantities`} icon={ClipboardList} tone="blue" />
    </div>

    <Notice tone="warning">Recorded waste cost is based only on waste logs in the selected period. Inventory value at risk is a separate exposure estimate, and potential savings are hypothetical—not guaranteed or observed savings.</Notice>

    <div className="two-column-grid finance-chart-grid">
      <Panel title="Highest-cost wasted items" subtitle="Ranked by calculated loss: quantity wasted × purchase cost per unit.">
        {byIngredient.length ? <div className="horizontal-bar-chart">{byIngredient.slice(0, 5).map((row) => <BarLine key={`${row.ingredient_id}-${row.name}`} label={row.name} value={row.cost} max={maxIngredient} valueLabel={formatLKR(row.cost)} subLabel={`${row.records} record${row.records === 1 ? '' : 's'}`} />)}</div> : <div className="empty-chart">No recorded waste for this period.</div>}
      </Panel>
      <Panel title="Loss by waste category" subtitle="Shows the recorded financial contribution of each reason.">
        {byCategory.length ? <div className="category-bars">{byCategory.map((row, index) => <div className="category-row" key={row.reason}><div className="category-head"><span><i className={`category-dot c-${index % 4}`} />{reasonLabel(row.reason)}</span><strong>{formatLKR(row.cost)}</strong></div><div className="category-track"><span className={`category-fill c-${index % 4}`} style={{ width: `${(row.cost / maxCategory) * 100}%` }} /></div><small>{`${row.share_percent.toFixed(1)}% of selected-period waste cost`}</small></div>)}</div> : <div className="empty-chart">No category costs to display.</div>}
      </Panel>
    </div>

    <Panel title="Waste-cost trend" subtitle={`Daily recorded waste cost during ${periodLabel}.`}>
      {trend.length ? <div className="trend-chart" aria-label="Recorded waste cost by date">
        {trend.map((point) => <div className="trend-column" key={point.date} title={`${formatDate(point.date)}: ${formatLKR(point.cost)}`}><div className="trend-bar-wrap"><div className="trend-bar" style={{ height: `${Math.max(5, (point.cost / maxTrend) * 100)}%` }} /></div><strong>{formatLKR(point.cost, { compact: true })}</strong><span>{new Date(`${point.date}T00:00:00`).toLocaleDateString('en-LK', { day: 'numeric', month: 'short' })}</span></div>)}
      </div> : <div className="empty-chart">No trend data in this reporting window.</div>}
    </Panel>

    <div className="two-column-grid saving-grid">
      <Panel title="Estimated savings scenario" subtitle="Adjust the assumed reduction rate to explore a prevention scenario.">
        <div className="savings-result"><div><span>Estimated potential savings</span><strong>{formatLKR(potentialSavings)}</strong><small>Based on {formatLKR(totalCost)} recorded waste cost</small></div><div className="savings-ring" style={{ '--percentage': `${reductionPercent * 3.6}deg` }}><span>{reductionPercent}%</span></div></div>
        <label className="range-label"><span>Assumed waste reduction</span><strong>{reductionPercent}%</strong></label>
        <input className="savings-range" type="range" min="0" max="50" step="5" value={reductionPercent} onChange={(event) => setReductionPercent(Number(event.target.value))} />
        <div className="range-scale"><span>0%</span><span>25%</span><span>50%</span></div>
        <p className="helper-copy">This is a configurable what-if assumption, not a validated AI prediction. If no waste is recorded in the selected period, estimated savings remain Rs. 0.</p>
      </Panel>
      <Panel title="Observed savings comparison" subtitle="Actual savings require comparable before-and-after intervention records.">
        <div className="observed-empty"><span className="observed-icon"><Info size={21} /></span><strong>Not available yet</strong><p>No adjusted baseline and post-intervention comparison records exist, so observed savings cannot be calculated honestly.</p><div className="formula-chip">Adjusted baseline cost − post-intervention cost</div></div>
      </Panel>
    </div>

    <Panel title="Inventory value at risk" subtitle="Purchase value of stock that is expired or may remain unused before near-term expiry. Not counted as waste cost unless later recorded as waste.">
      <div className="risk-value-list">
        {report.value_at_risk_items.length === 0 && <div className="empty-chart">No stock is currently at risk.</div>}
        {report.value_at_risk_items.map((item) => <div className="risk-value-row" key={item.ingredient_id}><div className="risk-value-name"><span className={`risk-value-icon ${item.risk_level === 'High' ? 'high' : 'medium'}`}><Package size={16} /></span><div><strong>{item.name}</strong><small>{round(item.at_risk_quantity)} {item.unit} estimated at risk · {item.days_to_expiry !== null && item.days_to_expiry < 0 ? 'expired stock' : `expiry in ${item.days_to_expiry} days`}</small></div></div><StatusBadge tone={item.risk_level === 'High' ? 'red' : 'orange'}>{item.risk_level} risk</StatusBadge><strong className="risk-value-amount">{formatLKR(item.value_at_risk)}</strong></div>)}
      </div>
      <div className="risk-total-row"><span>Total estimated inventory exposure</span><strong>{formatLKR(report.inventory_value_at_risk)}</strong></div>
    </Panel>

    <Panel title="Prioritised prevention opportunities" subtitle="Priority combines recorded waste cost in the selected period and separate inventory exposure.">
      {report.priorities.length ? <div className="priority-list">{report.priorities.map((entry, index) => <div className="priority-row" key={entry.ingredient_id}><span className="priority-rank">{index + 1}</span><div className="priority-main"><strong>{entry.name}</strong><p>{entry.recorded_loss > 0 ? `Recorded loss: ${formatLKR(entry.recorded_loss)}. ` : 'No recorded waste cost in this period. '}{entry.value_at_risk > 0 ? `Additional inventory exposure: ${formatLKR(entry.value_at_risk)}. ` : ''}{entry.recommendation}</p></div><div className="priority-values"><span>Waste cost <strong>{formatLKR(entry.recorded_loss)}</strong></span><span>At risk <strong>{formatLKR(entry.value_at_risk)}</strong></span></div></div>)}</div> : <div className="empty-chart">No financial priorities in this reporting period.</div>}
    </Panel>

    <Panel title="Waste records & calculated costs" subtitle="Correct a quantity or unit purchase cost and press Enter. The batch stock, cost and dashboard totals update." action={<span className="micro-tag">Saved in the database</span>}>
      {report.records.length ? <div className="table-wrap"><table className="waste-table">
        <thead><tr><th>Item &amp; date</th><th>Quantity wasted</th><th>Unit</th><th>Unit purchase cost</th><th>Reason</th><th>Calculated loss</th></tr></thead>
        <tbody>{report.records.map((record) => <tr key={record.id}>
          <td><div className="table-primary">{record.ingredient_name}</div><div className="table-secondary">W-{record.id} · {formatDate(record.waste_date)}</div></td>
          <td><input className="table-number-input" type="number" min="0" step="any" key={`${record.id}-q-${record.quantity}`} defaultValue={record.quantity} aria-label={`Quantity wasted for ${record.ingredient_name}`} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = record.quantity; event.currentTarget.blur(); } }} onBlur={(event) => commitRecord(record, 'quantity', event.target.value)} /></td>
          <td>{record.unit}</td>
          <td><label className="unit-cost-input"><span>Rs.</span><input type="number" min="0" step="any" key={`${record.id}-c-${record.purchase_cost_per_unit}`} defaultValue={record.purchase_cost_per_unit} aria-label={`Unit purchase cost for ${record.ingredient_name}`} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = record.purchase_cost_per_unit; event.currentTarget.blur(); } }} onBlur={(event) => commitRecord(record, 'purchase_cost_per_unit', event.target.value)} /></label></td>
          <td><StatusBadge tone={record.reason === 'expired_stock' ? 'red' : record.reason === 'spoilage' ? 'orange' : 'neutral'}>{reasonLabel(record.reason)}</StatusBadge></td>
          <td><strong>{formatLKR(record.loss)}</strong></td>
        </tr>)}</tbody>
        <tfoot><tr><td colSpan="5">Total recorded waste cost ({periodLabel})</td><td><strong>{formatLKR(totalCost)}</strong></td></tr></tfoot>
      </table></div> : <div className="empty-chart">No waste records exist for this reporting period. Recorded cost and estimated savings are Rs. 0.</div>}
    </Panel>

    <Notice>Priorities in this view are transparent, rule-based examples built from your recorded waste and stock. The interface does not run an AI model or establish causal savings.</Notice>
  </div>;
}

export default function InventoryRiskPage({ selectedDate }) {
  const [section, setSection] = useState('risk');
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [version, setVersion] = useState(0);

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

  // Runs a change on the server, then re-reads stock so every figure on the page comes from the database.
  const change = useCallback(async (action) => {
    const result = await action();
    await load();
    setVersion((current) => current + 1);
    return result;
  }, [load]);

  return <div className="page-stack inventory-theme">
    <PageHeading
      eyebrow="Component 02 · Detect risk before food is lost"
      title="Inventory & waste risk"
      description="Connect stock levels and expiry dates with forecast usage and historical waste. Use the same inventory context to understand recorded losses and possible savings."
      actions={<div className="section-switch"><button type="button" className={section === 'risk' ? 'active' : ''} onClick={() => setSection('risk')}><ShieldAlert size={15} /> Risk overview</button><button type="button" className={section === 'finance' ? 'active' : ''} onClick={() => setSection('finance')}><CircleDollarSign size={15} /> Cost &amp; savings</button></div>}
    />
    {section === 'risk' && <StockPlannerPanel selectedDate={selectedDate} />}
    {loading && <Notice><span role="status">Loading inventory…</span></Notice>}
    {loadError && <div className="page-stack"><Notice tone="warning">{overview ? `Could not refresh the inventory: ${loadError}` : `Could not load the inventory: ${loadError}`}</Notice><div><button type="button" className="button-secondary" onClick={() => { setLoading(true); load(); }}>Try again</button></div></div>}
    {overview && (section === 'risk'
      ? <RiskOverview onOpenFinancials={() => setSection('finance')} overview={overview} version={version} change={change} />
      : <FinancialAnalysis version={version} change={change} />)}
  </div>;
}
