import React, { useEffect, useRef, useState } from 'react';
import { Gavel, LogOut, Trophy } from 'lucide-react';
import { bidShare, clockTime, countdown, imageOf, portionText, rs, secondsUntil } from '../data/auctions.js';
import useAuctionFeed from '../hooks/useAuctionFeed.js';
import { fetchAuctions, placeAuctionBid } from '../services/api.js';
import { Plate } from './HomePage.jsx';
import './SurplusBiddingPage.css';

const QUICK_STEPS = [50, 100, 150];
const ORDER = { live: 0, upcoming: 1, won: 2, collected: 2, unsold: 2, cancelled: 3 };

const initialsOf = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || 'U';
const isOver = (meal) => !['live', 'upcoming'].includes(meal.state);
const tookPart = (meal) => meal.bids.some((bid) => bid.mine);
const lowestBid = (meal) => (meal.highest_bid === null ? meal.starting_price : meal.highest_bid + 1);
const suggestedBid = (meal) => (meal.highest_bid === null ? meal.starting_price : Math.min(meal.maximum_price, meal.highest_bid + 50));

// The server checks every bid again; this only gives a quick answer for simple mistakes.
function readBid(raw, meal) {
  const text = raw.trim().replace(/,/g, '');
  const range = `You can bid from ${rs(lowestBid(meal))} to ${rs(meal.maximum_price)}.`;
  if (!text) return { error: `Enter your bid. ${range}` };
  if (!/^\d+$/.test(text)) return { error: `Use whole rupees, with numbers only. ${range}` };
  const amount = Number(text);
  if (amount < lowestBid(meal)) return { error: meal.highest_bid === null ? `The lowest bid is ${rs(meal.starting_price)}. ${range}` : `Your bid must be more than ${rs(meal.highest_bid)}. ${range}` };
  if (amount > meal.maximum_price) return { error: `The highest bid allowed is ${rs(meal.maximum_price)}, which is 30% off the normal price. ${range}` };
  return { amount };
}

function cardNote(meal) {
  if (meal.state === 'cancelled') return 'Cancelled';
  if (meal.state === 'unsold') return 'No bids';
  if (meal.winner) return meal.won_by_me ? 'You won' : `Won by ${meal.winner}`;
  if (meal.highest_bid !== null) return <>Highest <b>{rs(meal.highest_bid)}</b></>;
  return <>Starts at <b>{rs(meal.starting_price)}</b></>;
}

function cardTag(meal, selected) {
  if (meal.leading) return <span className="bd-tag is-leading">You lead</span>;
  if (meal.state === 'live' && tookPart(meal)) return <span className="bd-tag is-outbid">Outbid</span>;
  if (meal.state === 'upcoming') return <span className="bd-tag">Opens {clockTime(meal.opens_at)}</span>;
  return selected ? <span className="bd-selected">Selected</span> : null;
}

function Result({ meal }) {
  if (meal.state === 'upcoming') return <div className="bd-result"><strong>Bidding opens at {clockTime(meal.opens_at)}</strong><p>The lowest bid will be {rs(meal.starting_price)} and the highest {rs(meal.maximum_price)}.</p></div>;
  if (meal.state === 'cancelled') return <div className="bd-result"><strong>Cancelled by the restaurant</strong><p>{meal.cancel_reason}. You do not have to pay anything.</p></div>;
  if (meal.state === 'unsold') return <div className="bd-result"><strong>No winner</strong><p>Bidding has ended and nobody placed a bid on this meal.</p></div>;
  if (meal.won_by_me) {
    return <div className="bd-result is-won">
      <strong>{meal.state === 'collected' ? 'Collected. Enjoy your meal!' : 'You won this meal'}</strong>
      {meal.state === 'won' && <><p>Pay {rs(meal.highest_bid)} at the restaurant and collect it by {clockTime(meal.collect_by)}.</p><p className="bd-code"><span>Pickup code</span><b>{meal.pickup_code}</b></p></>}
    </div>;
  }
  return <div className="bd-result"><strong>Won by {meal.winner}</strong><p>{meal.ended_early ? `They bid ${rs(meal.highest_bid)}, the maximum, so bidding closed at once.` : `Bidding has ended. The highest bid was ${rs(meal.highest_bid)}.`}</p></div>;
}

export default function SurplusBiddingPage({ user, onLogout }) {
  const { data, error: loadError, connected, now, reload } = useAuctionFeed(fetchAuctions);
  const [selectedId, setSelectedId] = useState(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const [bidInput, setBidInput] = useState(null); // null: follow the suggested amount
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [confirmWin, setConfirmWin] = useState(false);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef(null);
  const ledRef = useRef(new Set());

  const meals = [...(data?.listings ?? [])].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const mine = meals.filter(tookPart);
  const shown = onlyMine ? mine : meals;
  const selected = meals.find((meal) => meal.id === selectedId) || meals[0] || null;
  const live = meals.filter((meal) => meal.state === 'live');
  const upcoming = meals.filter((meal) => meal.state === 'upcoming');
  const toCollect = meals.filter((meal) => meal.won_by_me && meal.state === 'won');

  const clearNotes = () => { setError(''); setSuccess(''); setConfirmWin(false); };

  // Say so when another customer goes above a bid that was leading.
  useEffect(() => {
    if (!data) return;
    const passed = data.listings.find((meal) => ledRef.current.has(meal.id) && meal.state === 'live' && !meal.leading);
    if (passed) { setSuccess(''); setError(`Someone bid ${rs(passed.highest_bid)} on ${passed.item_name}. You are no longer the highest bidder.`); }
    ledRef.current = new Set(data.listings.filter((meal) => meal.leading).map((meal) => meal.id));
  }, [data]);

  const chooseMeal = (meal) => {
    setSelectedId(meal.id);
    setBidInput(null);
    clearNotes();
    if (window.matchMedia('(max-width: 899px)').matches) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      panelRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    }
  };

  const submitBid = async (raw) => {
    if (busy) return;
    const result = readBid(raw, selected);
    setConfirmWin(false);
    if (result.error) { setError(result.error); setSuccess(''); return; }
    setSelectedId(selected.id); // stay on this meal when the list changes order
    setBusy(true);
    try {
      const meal = await placeAuctionBid(selected.id, result.amount);
      setError('');
      setBidInput(null);
      setSuccess(meal.won_by_me ? `You won ${meal.item_name} for ${rs(result.amount)}.` : `Your bid of ${rs(result.amount)} is saved. You are the highest bidder.`);
    } catch (failure) {
      setSuccess('');
      setError(failure.message);
    } finally {
      await reload();
      setBusy(false);
    }
  };

  // The big clock follows the auction that closes next, or else the one that opens next.
  const focus = live.length ? live.reduce((a, b) => (a.closes_at <= b.closes_at ? a : b)) : upcoming.length ? upcoming.reduce((a, b) => (a.opens_at <= b.opens_at ? a : b)) : null;
  const together = live.filter((meal) => meal.closes_at === focus?.closes_at).length;
  let heading = { big: null, text: 'No meals on offer right now', sub: 'New meals appear here as soon as the restaurant adds them.' };
  if (!data) heading = { big: null, text: loadError ? 'Could not load the meals' : 'Loading meals…', sub: loadError };
  else if (live.length) heading = { big: countdown(secondsUntil(focus.closes_at, now)), text: 'left to bid', sub: together === live.length ? `${live.length === 1 ? '1 meal closes' : `All ${live.length} meals close together`} at ${clockTime(focus.closes_at)}.` : `${focus.item_name} closes first, at ${clockTime(focus.closes_at)}.` };
  else if (focus) heading = { big: countdown(secondsUntil(focus.opens_at, now)), text: 'until bidding opens', sub: `Bidding runs from ${clockTime(focus.opens_at)} to ${clockTime(focus.closes_at)}.` };
  const length = live.length ? new Date(focus.closes_at) - new Date(focus.opens_at) : 0;
  const used = length ? Math.min(100, Math.max(0, ((now - new Date(focus.opens_at)) / length) * 100)) : 0;

  const renderPanel = () => {
    const input = bidInput ?? String(suggestedBid(selected));
    const typed = /^\d+$/.test(input.trim().replace(/,/g, '')) ? Number(input.trim().replace(/,/g, '')) : null;
    const span = selected.maximum_price - selected.starting_price;
    const marker = Math.min(100, Math.max(0, (((typed ?? selected.starting_price) - selected.starting_price) / span) * 100));
    const quick = (selected.highest_bid === null ? [0, 50, 100].map((step) => selected.starting_price + step) : QUICK_STEPS.map((step) => selected.highest_bid + step)).filter((amount) => amount <= selected.maximum_price);
    const secondsLeft = secondsUntil(selected.closes_at, now);
    return <aside className="bd-panel" ref={panelRef} aria-label={`Bid on ${selected.item_name}`}>
      <div className="bd-panel-head">
        <Plate className="bd-panel-plate" src={imageOf(selected.item_name)} alt="" size={112} ring={bidShare(selected)} thickness={5} gap={5} color="#f2b632" />
        <div>
          <h2>{selected.item_name}</h2>
          <p className="bd-muted">{portionText(selected.portions)}, normal price {rs(selected.reference_price)}</p>
        </div>
      </div>

      <div className="bd-highest-row">
        <div>
          <p className="bd-muted">{selected.bids.length ? `Highest bid, ${selected.bids[0].bidder}` : 'No bids yet, starts at'}</p>
          <p className="bd-highest">{rs(selected.highest_bid ?? selected.starting_price)}</p>
        </div>
        <div className="bd-instant">
          <p className="bd-muted">Wins instantly</p>
          <p className="bd-instant-amount">{rs(selected.maximum_price)}</p>
        </div>
      </div>

      <div className="bd-range" aria-hidden="true">
        <span className="bd-range-fill" style={{ width: `${bidShare(selected) * 100}%` }} />
        {selected.state === 'live' && <span className="bd-range-marker" style={{ left: `${marker}%` }} />}
      </div>
      <div className="bd-range-labels"><span>Starts at {rs(selected.starting_price)}</span><span>Bids stop at 30% off</span></div>

      {selected.state === 'live' ? <form className="bd-form" onSubmit={(event) => { event.preventDefault(); submitBid(input); }} noValidate>
        <p className={`bd-left${secondsLeft <= 60 ? ' is-urgent' : ''}`}><b>{countdown(secondsLeft)}</b> left{selected.leading ? ', you are the highest bidder' : ''}</p>
        {!selected.leading && <>
          <label htmlFor="bd-bid-input" className="bd-label">Your bid for {selected.portions === 1 ? 'this meal' : `all ${selected.portions} portions`}</label>
          <div className={`bd-input-wrap ${error ? 'has-error' : ''}`}>
            <span aria-hidden="true">Rs.</span>
            <input id="bd-bid-input" type="text" inputMode="numeric" autoComplete="off" value={input} onChange={(event) => { setBidInput(event.target.value); clearNotes(); }} aria-invalid={Boolean(error)} aria-describedby="bd-helper bd-error" />
          </div>
          <p id="bd-helper" className="bd-helper">Type any amount from <b>{rs(lowestBid(selected))}</b> to <b>{rs(selected.maximum_price)}</b></p>
          <div className="bd-quick">
            {quick.map((amount) => <button type="button" key={amount} onClick={() => { setBidInput(String(amount)); clearNotes(); }}>{rs(amount)}</button>)}
          </div>
          <button type="submit" className="bd-bid-button" disabled={busy}><Gavel size={22} aria-hidden="true" /> {typed !== null ? `Bid ${rs(typed)}` : 'Place bid'}</button>
        </>}
        {confirmWin
          ? <div className="bd-confirm" role="group" aria-label="Confirm">
            <p>This buys the meal now for {rs(selected.maximum_price)}.</p>
            <button type="button" className="bd-bid-button" onClick={() => submitBid(String(selected.maximum_price))} disabled={busy}>Yes, win now</button>
            <button type="button" className="bd-win-button" onClick={() => setConfirmWin(false)}>Go back</button>
          </div>
          : <button type="button" className="bd-win-button" onClick={() => { clearNotes(); setConfirmWin(true); }} disabled={busy}>Win now for {rs(selected.maximum_price)}</button>}
      </form> : <Result meal={selected} />}

      <div className="bd-messages">
        <p id="bd-error" className="bd-error" role="alert">{error}</p>
        <p className="bd-success" role="status">{success}</p>
      </div>

      <h3 className="bd-bids-title">Bids so far</h3>
      {selected.bids.length ? <ul className="bd-bids">
        {selected.bids.map((bid, index) => <li key={bid.id} className={index === 0 ? 'is-top' : ''}>
          <span>{bid.bidder}</span><span className="bd-bid-time">{clockTime(bid.placed_at)}</span><span className="bd-bid-amount">{rs(bid.amount)}</span>
        </li>)}
      </ul> : <p className="bd-muted bd-no-bids">No bids yet.</p>}
    </aside>;
  };

  return <div className="bd-page">
    <section className={`bd-hero${selected ? '' : ' is-empty'}`}>
      <div className="bd-wrap">
        <header className="bd-topbar">
          <div className="bd-brand"><img src="/smartplate-logo.svg" alt="" width="36" height="36" /><span>SmartPlate</span></div>
          <div className="bd-user">
            <span className="bd-avatar" aria-hidden="true">{initialsOf(user?.full_name)}</span>
            <span className="bd-user-name">{user?.full_name}</span>
            <button type="button" className="bd-icon-button" onClick={onLogout} aria-label="Log out" title="Log out"><LogOut size={20} /></button>
          </div>
        </header>

        <div className="bd-timer">
          <div className="bd-timer-row">
            {heading.big && <span className="bd-big-clock">{heading.big}</span>}
            <div className="bd-timer-text">
              <h1>{heading.text}</h1>
              <p>{heading.sub}</p>
            </div>
          </div>
          {live.length > 0 && <>
            <div className="bd-progress" role="progressbar" aria-label="Bidding time used" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(used)}><span style={{ width: `${used}%` }} /></div>
            <div className="bd-progress-labels" aria-hidden="true"><span>{clockTime(focus.opens_at)}</span><span>{clockTime(focus.closes_at)}</span></div>
          </>}
        </div>
      </div>
    </section>

    {selected && <div className="bd-wrap bd-layout">
      {renderPanel()}
      <main className="bd-meals-area">
        {toCollect.map((meal) => <button type="button" className="bd-win-note" key={meal.id} onClick={() => chooseMeal(meal)}>
          <Trophy size={22} aria-hidden="true" />
          <span><strong>You won {meal.item_name}</strong> Pay {rs(meal.highest_bid)} and collect by {clockTime(meal.collect_by)}. Code <b>{meal.pickup_code}</b></span>
        </button>)}
        <div className="bd-filter" role="group" aria-label="Show">
          <button type="button" aria-pressed={!onlyMine} onClick={() => setOnlyMine(false)}>All meals {meals.length}</button>
          <button type="button" aria-pressed={onlyMine} onClick={() => setOnlyMine(true)}>My bids {mine.length}</button>
        </div>
        {shown.length ? <ul className="bd-meals">
          {shown.map((meal) => {
            const isSelected = meal.id === selected.id;
            return <li key={meal.id}>
              <button type="button" className={`bd-meal ${isOver(meal) ? 'is-closed' : ''}`} aria-pressed={isSelected} onClick={() => chooseMeal(meal)}>
                <Plate className="bd-meal-plate" src={imageOf(meal.item_name)} alt="" size={320} ring={bidShare(meal)} thickness={8} gap={8} color={isSelected ? '#f2b632' : '#2a7a4f'} />
                <span className="bd-meal-line"><span className="bd-meal-name">{meal.item_name}</span>{cardTag(meal, isSelected)}</span>
                <span className="bd-meal-line bd-muted"><span>{portionText(meal.portions)}</span><span>{cardNote(meal)}</span></span>
              </button>
            </li>;
          })}
        </ul> : <p className="bd-muted">You have not placed a bid yet.</p>}
        <p className="bd-ring-note">The ring shows how close the highest bid is to the instant win price. The winner gets all the portions shown.</p>
      </main>
    </div>}

    <footer className="bd-wrap bd-footer">
      <p>Pay at {data?.restaurant || 'the restaurant'} when you collect. There is no online payment.</p>
      <p className={`bd-live${connected && !loadError ? ' is-on' : ''}`} role="status">{loadError ? 'Connection lost. Trying again…' : connected ? 'Live' : 'Connecting…'}</p>
    </footer>
  </div>;
}
