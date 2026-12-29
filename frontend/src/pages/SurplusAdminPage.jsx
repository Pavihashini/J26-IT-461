import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Gavel, LogOut, Plus, Sparkles } from 'lucide-react';
import { MAXIMUM_SHARE, START_SHARE, bidShare, clockTime, countdown, dayAndTime, imageOf, menuDish, portionText, rs, secondsUntil } from '../data/auctions.js';
import { menuCategories, restaurantMenu } from '../data/restaurantMenu.js';
import useAuctionFeed from '../hooks/useAuctionFeed.js';
import { cancelAuction, createAuction, fetchAuctionSuggestions, fetchManagedAuctions, fetchPriceAdvice, markAuctionCollected } from '../services/api.js';
import { Plate } from './HomePage.jsx';
import { Dialog, FormError } from './InventoryRiskPage.jsx';
import './SurplusAdminPage.css';

const TABS = [
  { id: 'add', label: 'Add a meal' },
  { id: 'live', label: 'Live bidding' },
  { id: 'collect', label: 'To collect' },
  { id: 'history', label: 'History' },
];
const MINUTE = 60 * 1000;
const EVENING = { opens: 21 * 60, closes: 21 * 60 + 15 }; // the usual window: 9:00 to 9:15 PM

const STATE_LABEL = { upcoming: 'Opens soon', live: 'Live', won: 'To collect', collected: 'Collected', unsold: 'No bids', cancelled: 'Cancelled' };
const STATE_TONE = { upcoming: 'medium', live: 'low', won: 'medium', collected: 'low', unsold: 'high', cancelled: 'high' };

const initialsOf = (name) => String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || 'U';
const todayAt = (minutes) => { const date = new Date(); date.setHours(0, minutes, 0, 0); return date; };
const expiryText = (days) => (days === 0 ? 'expires today' : days === 1 ? 'expires tomorrow' : `expires in ${days} days`);

const percent = (share) => `${Math.round(share * 100)}%`;
const OUTSIDE = { portions: 'number of portions', price_per_portion: 'price', minutes_open: 'bidding time', minutes_to_collect: 'collection time', opening_hour: 'opening hour' };

/* ------------------------------------------------------------ AI starting price */
function PriceAdvice({ request, chosen, onUse }) {
  const [state, setState] = useState({ key: '', advice: null, error: '' });
  const key = JSON.stringify(request);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      const { when, minutes, collectMinutes, ...listing } = JSON.parse(key);
      const { opens, closes, collectBy } = biddingTimes(when, minutes, collectMinutes);
      fetchPriceAdvice({ ...listing, opens_at: opens, closes_at: closes.toISOString(), collect_by: collectBy.toISOString() })
        .then((advice) => { if (!cancelled) setState({ key, advice, error: '' }); })
        .catch((failure) => { if (!cancelled) setState({ key, advice: null, error: failure.message }); });
    }, 350); // wait until the admin stops typing
    return () => { cancelled = true; clearTimeout(timer); };
  }, [key]);

  if (state.key !== key) return <section className="sa-ai" role="status"><p className="sa-ai-note">Working out a starting price…</p></section>;
  if (state.error) return <section className="sa-ai"><p className="sa-ai-note">No AI price right now, so the usual 20% is used. ({state.error})</p></section>;
  const { recommended, usual, options, finished_auctions_used: used, outside_training: outside } = state.advice;
  const same = recommended.price === usual.price;
  return <section className="sa-ai" aria-label="AI starting price">
    <div className="sa-ai-head">
      <div>
        <h3><Sparkles size={18} aria-hidden="true" /> AI suggests {rs(recommended.price)}</h3>
        <p>{same ? 'The usual 20% is the best start for this meal.' : `${percent(recommended.share)} of the normal price, instead of the usual 20%.`}</p>
      </div>
      {chosen === recommended.price
        ? <span className="iv-pill is-low">In use</span>
        : <button type="button" className="iv-btn is-yellow" onClick={() => onUse(recommended.price)}>Use {rs(recommended.price)}</button>}
    </div>
    <table className="sa-ai-table">
      <thead><tr><th scope="col">Start at</th><th scope="col">Chance to sell</th><th scope="col">Likely final bid</th></tr></thead>
      <tbody>{(same ? [recommended] : [recommended, usual]).map((option) => <tr key={option.share}><th scope="row">{rs(option.price)} <small>{option === usual || same ? 'usual' : 'AI'}</small></th><td>{percent(option.sale_chance)}</td><td>{rs(option.expected_winning_bid)}</td></tr>)}</tbody>
    </table>
    <details>
      <summary>Compare all prices</summary>
      <ul className="sa-ai-options">{options.map((option) => <li key={option.share}>
        <button type="button" aria-pressed={chosen === option.price} onClick={() => onUse(option.price)}>
          <span>{rs(option.price)}</span>
          <span className="sa-ai-bar" aria-hidden="true"><i style={{ width: percent(option.sale_chance) }} /></span>
          <span>{percent(option.sale_chance)} to sell</span>
        </button>
      </li>)}</ul>
    </details>
    {outside.length > 0 && <p className="sa-ai-note is-warning">This is only a guess. The AI has not learned from auctions with this {outside.map((name) => OUTSIDE[name] || name).join(' or ')}.</p>}
    <p className="sa-ai-note">Estimates from simulated auctions, not real bids. {used ? `Your last ${used} finished auctions are taken into account.` : 'Your own auctions count once 3 have finished.'}</p>
  </section>;
}

function biddingTimes(when, minutes, collectMinutes) {
  const closes = when === 'evening' ? todayAt(EVENING.closes) : new Date(Date.now() + Number(minutes) * MINUTE);
  return {
    opens: when === 'evening' && Date.now() < todayAt(EVENING.opens).getTime() ? todayAt(EVENING.opens).toISOString() : null,
    closes,
    collectBy: new Date(closes.getTime() + Number(collectMinutes) * MINUTE),
  };
}

/* ------------------------------------------------------------ add a meal */
function ListingForm({ start, onSaved, onClose }) {
  const atRisk = start.source === 'at_risk';
  const [name, setName] = useState(start.name || restaurantMenu[0].name);
  const [portions, setPortions] = useState(String(start.portions || 1));
  const [price, setPrice] = useState(String(start.price || menuDish(start.name || restaurantMenu[0].name)?.samplePrice || ''));
  const [starting, setStarting] = useState(''); // empty: 20% of the normal price
  const eveningOpen = Date.now() < todayAt(EVENING.closes).getTime() - MINUTE;
  const [when, setWhen] = useState(eveningOpen ? 'evening' : 'now');
  const [minutes, setMinutes] = useState('15');
  const [collectMinutes, setCollectMinutes] = useState('60');
  const [safe, setSafe] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const count = Number(portions);
  const pack = Number(price) * count;
  const valid = Number.isInteger(count) && count > 0 && Number.isInteger(Number(price)) && Number(price) >= 10;
  const lowest = Math.max(1, Math.round(pack * START_SHARE));
  const maximum = Math.round(pack * MAXIMUM_SHARE);
  const first = starting === '' ? lowest : Number(starting);
  const { opens, closes, collectBy } = biddingTimes(when, minutes, collectMinutes);

  const chooseDish = (event) => {
    setName(event.target.value);
    setPrice(String(menuDish(event.target.value)?.samplePrice || ''));
    setStarting('');
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!valid) return setError('Enter whole numbers for the portions and the price (Rs. 10 or more).');
    if (start.maxPortions && count > start.maxPortions) return setError(`There is only enough stock for ${portionText(start.maxPortions)}.`);
    if (!Number.isInteger(first) || first < lowest || first >= maximum) return setError(`The starting price must be from ${rs(lowest)} to ${rs(maximum - 1)}.`);
    if (!safe) return setError('Check the food first, then tick the safety box.');
    setBusy(true);
    setError('');
    try {
      await createAuction({
        source: start.source,
        dish_id: start.dishId ?? null,
        item_name: name,
        portions: count,
        price_per_portion: Number(price),
        starting_price: starting === '' ? null : first,
        opens_at: opens,
        closes_at: closes.toISOString(),
        collect_by: collectBy.toISOString(),
        safety_confirmed: true,
      });
      await onSaved(name);
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
    return undefined;
  };

  return <form className="iv-form" onSubmit={submit} noValidate>
    <div className="iv-form-grid">
      {atRisk
        ? <label className="wide"><span>Dish to cook</span><input type="text" readOnly value={name} /></label>
        : <label className="wide"><span>Cooked meal that was not sold</span><select value={name} onChange={chooseDish} autoFocus>
          {menuCategories.map((category) => <optgroup key={category} label={category}>{restaurantMenu.filter((dish) => dish.category === category).map((dish) => <option key={dish.id} value={dish.name}>{dish.name}</option>)}</optgroup>)}
        </select></label>}
      <label><span>Portions in this pack</span><input type="number" min="1" max={start.maxPortions || 100} step="1" value={portions} onChange={(event) => { setPortions(event.target.value); setStarting(''); }} autoFocus={atRisk} /></label>
      <label><span>Normal price of 1 portion (Rs.)</span><input type="number" min="10" step="1" value={price} onChange={(event) => { setPrice(event.target.value); setStarting(''); }} /></label>
      <label className="wide"><span>Starting price for the pack (Rs.)</span><input type="number" min={valid ? lowest : 1} step="1" value={starting} placeholder={valid ? `${lowest} (20% of the normal price)` : ''} onChange={(event) => setStarting(event.target.value)} /></label>
      <label><span>Bidding time</span><select value={when} onChange={(event) => setWhen(event.target.value)}>
        <option value="evening" disabled={!eveningOpen}>Tonight, 9:00 to 9:15 PM</option>
        <option value="now">Start now</option>
      </select></label>
      {when === 'now' && <label><span>Keep open for</span><select value={minutes} onChange={(event) => setMinutes(event.target.value)}>
        {[['2', '2 minutes (test)'], ['15', '15 minutes'], ['30', '30 minutes'], ['60', '1 hour']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>}
      <label><span>Winner must collect</span><select value={collectMinutes} onChange={(event) => setCollectMinutes(event.target.value)}>
        {[['30', 'Within 30 minutes'], ['60', 'Within 1 hour'], ['120', 'Within 2 hours']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>

    {valid && <PriceAdvice request={{ item_name: name, portions: count, price_per_portion: Number(price), when, minutes, collectMinutes }} chosen={first} onUse={(value) => { setStarting(String(value)); setError(''); }} />}
    {valid && <dl className="sa-sum">
      <div><dt>Normal price</dt><dd>{rs(pack)}</dd></div>
      <div><dt>Bids from</dt><dd>{rs(first || lowest)}</dd></div>
      <div><dt>Wins at once</dt><dd>{rs(maximum)}</dd></div>
      <div><dt>Collect by</dt><dd>{clockTime(collectBy)}</dd></div>
    </dl>}
    {atRisk && <p className="iv-hint">The ingredients leave your stock now, first-expiring first. Stock that expires before the collection day is never used.</p>}
    <label className="sa-safe"><input type="checkbox" checked={safe} onChange={(event) => { setSafe(event.target.checked); setError(''); }} /><span>I checked this food. It is safe to eat until {clockTime(collectBy)}.</span></label>

    <FormError message={error} />
    <div className="iv-form-actions"><span className="iv-grow" /><button type="button" className="iv-btn is-outline" onClick={onClose}>Cancel</button><button type="submit" className="iv-btn is-forest" disabled={busy}><Gavel size={16} aria-hidden="true" /> Put up for bidding</button></div>
  </form>;
}

function AddTab({ version, onAdd }) {
  const [state, setState] = useState({ list: null, error: '' });
  useEffect(() => {
    let cancelled = false;
    fetchAuctionSuggestions()
      .then((list) => { if (!cancelled) setState({ list, error: '' }); })
      .catch((failure) => { if (!cancelled) setState({ list: [], error: failure.message }); });
    return () => { cancelled = true; };
  }, [version]);
  const { list, error } = state;

  return <>
    <section className="sa-leftover">
      <div><h2>Cooked, but not sold?</h2><p>Put today&apos;s leftover meals up for bidding.</p></div>
      <button type="button" className="iv-btn is-yellow" onClick={() => onAdd({ source: 'leftover' })}><Plus size={16} aria-hidden="true" /> Add a leftover meal</button>
    </section>

    <h2 className="sa-title">Cook from stock that may be wasted</h2>
    <p className="iv-muted-line">From your inventory: stock that expires within 3 days, or that the waste risk model warns about. Expired stock is never included.</p>
    {list === null && <p className="iv-muted-line sa-gap" role="status">Checking your stock…</p>}
    {error && <p className="iv-form-error" role="alert">{error}</p>}
    {list?.length === 0 && !error && <p className="sa-empty">No dish can be cooked from stock at risk right now.</p>}
    {list?.length > 0 && <ul className="sa-grid">
      {list.map((dish) => <li key={dish.dish_id} className="sa-tile">
        <Plate className="sa-plate" src={imageOf(dish.dish_name)} alt="" size={200} ring={Math.min(1, dish.rescued_value / list[0].rescued_value)} thickness={6} gap={6} />
        <div className="sa-tile-text">
          <h3>{dish.dish_name}</h3>
          <p className="sa-save">Uses {rs(dish.rescued_value)} of stock at risk</p>
          <ul>{dish.at_risk.slice(0, 2).map((use) => <li key={use.ingredient_name}>{use.ingredient_name} {expiryText(use.days_to_expiry)}{use.waste_chance !== null ? `, ${Math.round(use.waste_chance * 100)}% waste risk` : ''}</li>)}{dish.at_risk.length > 2 && <li>and {dish.at_risk.length - 2} more</li>}</ul>
          <button type="button" className="iv-btn is-forest" onClick={() => onAdd({ source: 'at_risk', dishId: dish.dish_id, name: dish.dish_name, portions: dish.suggested_portions, maxPortions: dish.max_portions })}>Offer {portionText(dish.suggested_portions)}</button>
        </div>
      </li>)}
    </ul>}
  </>;
}

/* ------------------------------------------------------------ listings */
function CancelForm({ listing, onDone, onClose }) {
  const [reason, setReason] = useState('');
  const [returnStock, setReturnStock] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    if (!reason.trim()) return setError('Write a short reason. Customers who placed a bid will see it.');
    setBusy(true);
    try {
      await cancelAuction(listing.id, { reason: reason.trim(), return_stock: returnStock });
      await onDone();
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
    return undefined;
  };
  return <form className="iv-form" onSubmit={submit} noValidate>
    {listing.bid_count > 0 && <p className="iv-callout is-warning">This meal already has {listing.bid_count} {listing.bid_count === 1 ? 'bid' : 'bids'}. Nobody will get it if you cancel.</p>}
    <div className="iv-form-grid sa-gap"><label className="wide"><span>Reason</span><input type="text" maxLength={200} value={reason} onChange={(event) => { setReason(event.target.value); setError(''); }} placeholder="e.g. Listed by mistake" autoFocus /></label></div>
    {listing.can_return_stock && <label className="sa-safe"><input type="checkbox" checked={returnStock} onChange={(event) => setReturnStock(event.target.checked)} /><span>It was not cooked. Put the ingredients back into stock.</span></label>}
    <FormError message={error} />
    <div className="iv-form-actions"><span className="iv-grow" /><button type="button" className="iv-btn is-outline" onClick={onClose}>Keep it</button><button type="submit" className="iv-btn is-danger" disabled={busy}>Cancel this listing</button></div>
  </form>;
}

function ListingRow({ listing, now, children }) {
  const [open, setOpen] = useState(false);
  const { state } = listing;
  let time = dayAndTime(listing.closes_at);
  if (state === 'live') time = `${countdown(secondsUntil(listing.closes_at, now))} left`;
  else if (state === 'upcoming') time = `Opens at ${clockTime(listing.opens_at)}`;
  const late = state === 'won' && new Date(listing.collect_by).getTime() < now;
  return <li className="sa-row">
    <Plate className="sa-row-plate" src={imageOf(listing.item_name)} alt="" size={96} ring={bidShare(listing)} thickness={5} gap={4} />
    <div className="sa-row-main">
      <h3>{listing.item_name}</h3>
      <p>{portionText(listing.portions)}, normal price {rs(listing.reference_price)}</p>
      <p>{listing.source === 'at_risk' ? `Cooked from stock at risk${listing.ingredient_cost !== null ? `, ingredients ${rs(listing.ingredient_cost)}` : ''}` : 'Leftover meal'}</p>
      {listing.cancel_reason && <p>Reason: {listing.cancel_reason}</p>}
    </div>
    <div className="sa-row-bid">
      <strong>{listing.highest_bid !== null ? rs(listing.highest_bid) : 'No bids'}</strong>
      {listing.bid_count > 0
        ? <button type="button" className="iv-link" aria-expanded={open} onClick={() => setOpen(!open)}>{listing.bid_count} {listing.bid_count === 1 ? 'bid' : 'bids'}</button>
        : <p>Starts at {rs(listing.starting_price)}</p>}
    </div>
    <div className="sa-row-side"><span className={`iv-pill is-${late ? 'high' : STATE_TONE[state]}`}>{late ? 'Not collected' : STATE_LABEL[state]}</span><p>{time}</p></div>
    {listing.winner && <div className="sa-winner">
      <p><strong>{listing.winner.name}</strong> {[listing.winner.phone, listing.winner.email].filter(Boolean).join(', ')}</p>
      {state === 'won' && <p>Pays {rs(listing.winner.amount)}, collects by {clockTime(listing.collect_by)}. Code <b>{listing.pickup_code}</b></p>}
    </div>}
    {children && <div className="sa-row-actions">{children}</div>}
    {open && <ol className="sa-bids">{listing.bids.map((bid) => <li key={bid.id}><span>{bid.customer}</span><span>{clockTime(bid.placed_at)}</span><b>{rs(bid.amount)}</b></li>)}</ol>}
  </li>;
}

/* ---------------------------------------------------------------- page */
export default function SurplusAdminPage({ user, onLogout, onOpenForecast, onOpenInventory }) {
  const { data, error, now, reload } = useAuctionFeed(fetchManagedAuctions);
  const [tab, setTab] = useState('add');
  const [adding, setAdding] = useState(null);
  const [cancelling, setCancelling] = useState(null);
  const [message, setMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [version, setVersion] = useState(0); // new suggestions after stock was used or returned
  const [busyId, setBusyId] = useState(null);

  const listings = data?.listings ?? [];
  const groups = {
    live: listings.filter((row) => row.state === 'live' || row.state === 'upcoming').reverse(), // closing first
    collect: listings.filter((row) => row.state === 'won'),
    history: listings.filter((row) => ['collected', 'unsold', 'cancelled'].includes(row.state)),
  };
  const summary = data?.summary;
  const name = user?.full_name || '';

  const goTo = useCallback((id) => { setTab(id); setMessage(''); setActionError(''); }, []);
  const onTabKeyDown = (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = TABS[(TABS.findIndex((entry) => entry.id === tab) + step + TABS.length) % TABS.length].id;
    goTo(next);
    document.getElementById(`sa-tab-${next}`)?.focus();
  };

  const collected = async (listing) => {
    setBusyId(listing.id);
    setActionError('');
    try {
      await markAuctionCollected(listing.id);
      setMessage(`${listing.item_name} was collected. ${rs(listing.highest_bid)} recovered.`);
    } catch (failure) {
      setActionError(failure.message);
    }
    await reload();
    setBusyId(null);
  };

  const cancelButton = (listing) => <button type="button" className="iv-btn is-outline" onClick={() => setCancelling(listing)}>Cancel listing</button>;
  const actionsFor = (listing) => {
    if (listing.state === 'won') return <><button type="button" className="iv-btn is-forest" onClick={() => collected(listing)} disabled={busyId === listing.id}><CheckCircle2 size={16} aria-hidden="true" /> Paid and collected</button>{cancelButton(listing)}</>;
    if (listing.state === 'live' || listing.state === 'upcoming') return cancelButton(listing);
    if (listing.state === 'unsold') return <button type="button" className="iv-btn is-outline" onClick={() => setAdding({ source: 'leftover', name: listing.item_name, portions: listing.portions, price: Math.round(listing.reference_price / listing.portions) })}>Offer again</button>;
    return null;
  };
  const emptyText = { live: 'No meals are up for bidding. Add one from the first tab.', collect: 'No meals are waiting to be collected.', history: 'Finished bidding appears here.' };

  return <div className="iv-page sa-page">
    <div className="iv-forest" aria-hidden="true" />
    <header className="iv-header">
      <div className="iv-brand"><img src="/smartplate-logo.svg" alt="" width="36" height="36" /><span>SmartPlate</span></div>
      <nav className="iv-nav" aria-label="Main components">
        <button type="button" className="iv-nav-link" onClick={onOpenForecast}>Demand forecast</button>
        <button type="button" className="iv-nav-link" onClick={onOpenInventory}>Inventory</button>
        <button type="button" className="iv-nav-link is-active" aria-current="page">Bidding</button>
      </nav>
      <div className="iv-user">
        <span className="iv-avatar" aria-hidden="true">{initialsOf(name)}</span>
        <span className="iv-user-name">{name}</span>
        <button type="button" className="iv-logout" onClick={onLogout} aria-label="Log out" title="Log out"><LogOut size={19} aria-hidden="true" /></button>
      </div>
    </header>

    <section className="iv-hero-wrap" aria-label="Bidding summary">
      <p className="iv-amount">{summary ? rs(summary.recovered) : '…'}</p>
      <h1 className="iv-hero-title">recovered from surplus food</h1>
      <p className="iv-hero-sub">{summary ? `Last ${summary.days} days: ${portionText(summary.portions_collected)} collected, ${summary.won_count} of ${summary.finished_count} finished meals sold${summary.awaiting ? `, ${rs(summary.awaiting)} still to be collected` : ''}.` : ' '}</p>
    </section>

    <div className="iv-tabs" role="tablist" aria-label="Bidding sections" onKeyDown={onTabKeyDown}>
      {TABS.map((entry) => <button type="button" key={entry.id} id={`sa-tab-${entry.id}`} role="tab" aria-selected={tab === entry.id} aria-controls="sa-panel" tabIndex={tab === entry.id ? 0 : -1} className={`iv-tab${tab === entry.id ? ' is-active' : ''}`} onClick={() => goTo(entry.id)}>{entry.label}{groups[entry.id]?.length && entry.id !== 'history' ? ` (${groups[entry.id].length})` : ''}</button>)}
    </div>

    <div className="iv-content" id="sa-panel" role="tabpanel" aria-labelledby={`sa-tab-${tab}`}>
      {error && <div className="iv-callout is-warning sa-note" role="alert"><span>Could not load the bidding data: {error}</span></div>}
      {actionError && <div className="iv-callout is-warning sa-note" role="alert"><span>{actionError}</span></div>}
      {message && <div className="iv-callout sa-note" role="status"><CheckCircle2 size={16} aria-hidden="true" /><span>{message}</span></div>}
      {tab === 'add' && <AddTab version={version} onAdd={setAdding} />}
      {tab !== 'add' && data && (groups[tab].length
        ? <ul className="sa-rows">{groups[tab].map((listing) => <ListingRow key={listing.id} listing={listing} now={now}>{actionsFor(listing)}</ListingRow>)}</ul>
        : <p className="sa-empty">{emptyText[tab]}</p>)}
    </div>

    {adding && <Dialog title={adding.source === 'at_risk' ? 'Cook and offer a meal' : 'Offer a leftover meal'} onClose={() => setAdding(null)}>
      <ListingForm start={adding} onClose={() => setAdding(null)} onSaved={async (item) => { await reload(); setAdding(null); setVersion((value) => value + 1); goTo('live'); setMessage(`${item} is up for bidding.`); }} />
    </Dialog>}
    {cancelling && <Dialog title={`Cancel ${cancelling.item_name}?`} onClose={() => setCancelling(null)}>
      <CancelForm listing={cancelling} onClose={() => setCancelling(null)} onDone={async () => { await reload(); setCancelling(null); setVersion((value) => value + 1); setMessage('The listing was cancelled.'); }} />
    </Dialog>}
  </div>;
}
