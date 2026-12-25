import React, { useEffect, useRef, useState } from 'react';
import { Gavel, LogOut } from 'lucide-react';
import { createMeals } from '../data/biddingData.js';
import { BID_WINDOW, bidWindowState, formatHMS, maximumBid, startingBid } from '../utils.js';
import { Plate } from './HomePage.jsx';
import './SurplusBiddingPage.css';

const WINDOW_SECONDS = (BID_WINDOW.closeMinutes - BID_WINDOW.openMinutes) * 60;
const DEMO_START = [21, 6, 36]; // 9:06:36 PM, so 8:24 is left
const QUICK_STEPS = [50, 100, 150];

const rs = (amount) => `Rs. ${amount.toLocaleString('en-US')}`;
const secondsOfDay = (date) => date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds();
const bigClock = (seconds) => formatHMS(seconds).replace(/^0/, '');
const clockLabel = (seconds) => {
  const hour24 = Math.floor(seconds / 3600) % 24;
  const minute = Math.floor((seconds % 3600) / 60);
  return `${hour24 % 12 || 12}:${String(minute).padStart(2, '0')} ${hour24 >= 12 ? 'PM' : 'AM'}`;
};
const initialsOf = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('') || 'U';

/* What a meal looks like at a given time: only bids placed by now are visible. */
function analyze(meal, nowSeconds, phase) {
  const bids = meal.bids.filter((bid) => bid.at <= nowSeconds).sort((a, b) => b.at - a.at || b.seq - a.seq);
  const start = startingBid(meal.mealPrice);
  const max = maximumBid(meal.mealPrice);
  const top = bids.reduce((best, bid) => (!best || bid.amount > best.amount ? bid : best), null);
  const instantWin = bids.find((bid) => bid.amount >= max) || null;
  const state = phase === 'before' ? 'before' : instantWin ? 'won' : phase === 'after' ? 'ended' : 'live';
  return {
    ...meal, bids, start, max, top, state,
    highest: top ? top.amount : 0,
    winner: instantWin || (phase === 'after' ? top : null),
    minBid: top ? top.amount + 1 : start,
  };
}

const ringOf = (meal) => (meal.highest > 0 ? Math.min(1, Math.max(0, (meal.highest - meal.start) / (meal.max - meal.start))) : 0);
const defaultBid = (meal) => (meal.highest > 0 ? Math.min(meal.max, meal.highest + 50) : meal.start);
const whoWon = (bid) => (bid.mine ? 'You' : bid.bidder);

function checkBid(raw, meal, phase) {
  if (meal.state === 'won' || meal.state === 'ended' || phase === 'after') return { error: 'This meal is closed, so it does not accept bids any more.' };
  if (phase === 'before') return { error: `Bidding has not opened yet. Bids are accepted between ${BID_WINDOW.label}.` };
  const text = raw.trim().replace(/,/g, '');
  if (!text) return { error: `Enter your bid. You can bid any whole amount from ${rs(meal.minBid)} to ${rs(meal.max)}.` };
  if (!/^\d+(\.\d+)?$/.test(text)) return { error: `Use numbers only, for example ${meal.minBid}. You can bid any whole amount from ${rs(meal.minBid)} to ${rs(meal.max)}.` };
  if (text.includes('.')) return { error: `Bids must be whole rupees, with no cents. You can bid any whole amount from ${rs(meal.minBid)} to ${rs(meal.max)}.` };
  const amount = Number(text);
  if (amount < meal.minBid) {
    return { error: meal.highest > 0
      ? `Your bid must be more than the highest bid of ${rs(meal.highest)}. You can bid from ${rs(meal.minBid)} to ${rs(meal.max)}.`
      : `The lowest bid is ${rs(meal.start)}, which is 20% of the meal price. You can bid from ${rs(meal.start)} to ${rs(meal.max)}.` };
  }
  if (amount > meal.max) return { error: `The highest bid allowed is ${rs(meal.max)}, which is 30% off the meal price. You can bid from ${rs(meal.minBid)} to ${rs(meal.max)}.` };
  return { amount };
}

export default function SurplusBiddingPage({ user, onLogout }) {
  const [meals, setMeals] = useState(createMeals);
  const [selectedId, setSelectedId] = useState('chicken-biryani');
  const [bidInput, setBidInput] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [demo, setDemo] = useState(true);
  const [, setTick] = useState(0);
  const demoStart = useRef(Date.now());
  const bidCounter = useRef(1000);
  const panelRef = useRef(null);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const currentDate = () => (demo
    ? new Date(2000, 0, 1, DEMO_START[0], DEMO_START[1], DEMO_START[2] + Math.floor((Date.now() - demoStart.current) / 1000))
    : new Date());

  const date = currentDate();
  const nowSeconds = secondsOfDay(date);
  const { phase, seconds } = bidWindowState(date);
  const view = meals.map((meal) => analyze(meal, nowSeconds, phase));
  const selected = view.find((meal) => meal.id === selectedId) || view[0];
  const openCount = view.filter((meal) => meal.state === 'live' || meal.state === 'before').length;

  // Typed amount, for the marker and the button label.
  const typed = /^\d+$/.test(bidInput.trim().replace(/,/g, '')) ? Number(bidInput.trim().replace(/,/g, '')) : null;
  const span = selected.max - selected.start;
  const fillPercent = selected.highest > 0 ? Math.min(100, Math.max(0, ((selected.highest - selected.start) / span) * 100)) : 0;
  const markerAmount = typed ?? (selected.highest || selected.start);
  const markerPercent = Math.min(100, Math.max(0, ((markerAmount - selected.start) / span) * 100));
  const quickAmounts = (selected.highest > 0
    ? QUICK_STEPS.map((step) => selected.highest + step)
    : [selected.start, selected.start + 50, selected.start + 100]).filter((amount) => amount <= selected.max);

  const resetMessages = () => { setError(''); setSuccess(''); };

  const chooseMeal = (meal) => {
    setSelectedId(meal.id);
    setBidInput(String(defaultBid(meal)));
    resetMessages();
    if (window.matchMedia('(max-width: 899px)').matches) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      panelRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
    }
  };

  const toggleDemo = () => {
    const next = !demo;
    setDemo(next);
    resetMessages();
    if (next) {
      demoStart.current = Date.now();
      const fresh = createMeals();
      setMeals(fresh);
      const meal = analyze(fresh.find((item) => item.id === selectedId) || fresh[0], DEMO_START[0] * 3600 + DEMO_START[1] * 60 + DEMO_START[2], 'open');
      setBidInput(String(defaultBid(meal)));
    }
  };

  // Set the starting amount once, for the first meal shown.
  useEffect(() => { setBidInput(String(defaultBid(selected))); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submitBid = (raw) => {
    const moment = currentDate();
    const at = secondsOfDay(moment);
    const state = bidWindowState(moment);
    const meal = analyze(meals.find((item) => item.id === selected.id), at, state.phase);
    const result = checkBid(raw, meal, state.phase);
    if (result.error) { setError(result.error); setSuccess(''); return; }
    const { amount } = result;
    bidCounter.current += 1;
    const bid = { id: `you-${bidCounter.current}`, bidder: 'You', amount, at, seq: bidCounter.current, mine: true };
    setMeals((previous) => previous.map((item) => (item.id === meal.id ? { ...item, bids: [...item.bids, bid] } : item)));
    setError('');
    if (amount >= meal.max) {
      setSuccess(`You won ${meal.name} for ${rs(amount)}. The bid reached the maximum, so this meal is now closed.`);
    } else {
      setSuccess(`Your bid of ${rs(amount)} was placed. You are the highest bidder for ${meal.name}.`);
      setBidInput(String(Math.min(meal.max, amount + 50)));
    }
  };

  const clockHeading = phase === 'open'
    ? { big: bigClock(seconds), text: 'left to bid tonight', sub: openCount === 0 ? 'Every meal has been won.' : `All ${openCount} ${openCount === 1 ? 'meal closes' : 'meals close together'} at ${clockLabel(BID_WINDOW.closeMinutes * 60)}.` }
    : phase === 'before'
      ? { big: bigClock(seconds), text: 'until bidding opens', sub: `Bidding runs ${BID_WINDOW.label}. All ${openCount} meals show their starting price.` }
      : { big: null, text: 'Bidding is closed for tonight', sub: 'The highest bid won each meal that had bids.' };
  const elapsed = phase === 'open' ? WINDOW_SECONDS - seconds : phase === 'after' ? WINDOW_SECONDS : 0;

  const resultBlock = () => {
    if (selected.state === 'won') {
      return <div className="bd-result"><strong>{selected.winner.mine ? 'You won this meal' : `Won by ${selected.winner.bidder}`}</strong><p>{whoWon(selected.winner)} bid {rs(selected.winner.amount)}, the maximum, so the meal closed at once.</p></div>;
    }
    if (selected.state === 'ended') {
      return selected.winner
        ? <div className="bd-result"><strong>{selected.winner.mine ? 'You won this meal' : `Won by ${selected.winner.bidder}`}</strong><p>Bidding has ended. The highest bid was {rs(selected.winner.amount)}.</p></div>
        : <div className="bd-result"><strong>No winner</strong><p>Bidding has ended and nobody placed a bid on this meal.</p></div>;
    }
    return <div className="bd-result"><strong>Bidding opens at {clockLabel(BID_WINDOW.openMinutes * 60)}</strong><p>The lowest bid will be {rs(selected.start)} and the highest {rs(selected.max)}.</p></div>;
  };

  return <div className="bd-page">
    <section className="bd-hero">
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
            {clockHeading.big && <span className="bd-big-clock">{clockHeading.big}</span>}
            <div className="bd-timer-text">
              <h1>{clockHeading.text}</h1>
              <p>{clockHeading.sub}</p>
            </div>
          </div>
          <div className="bd-progress" role="progressbar" aria-label="Bidding time used" aria-valuemin="0" aria-valuemax={WINDOW_SECONDS} aria-valuenow={elapsed}><span style={{ width: `${(elapsed / WINDOW_SECONDS) * 100}%` }} /></div>
          <div className="bd-progress-labels" aria-hidden="true"><span>9:00 PM</span><span>9:05</span><span>9:10</span><span>9:15 PM</span></div>
        </div>
      </div>
    </section>

    <div className="bd-wrap bd-layout">
      <aside className="bd-panel" ref={panelRef} aria-label={`Bid on ${selected.name}`}>
        <div className="bd-panel-head">
          <Plate className="bd-panel-plate" src={selected.image} alt="" size={112} ring={ringOf(selected)} thickness={5} gap={5} color="#f2b632" />
          <div>
            <h2>{selected.name}</h2>
            <p className="bd-muted">{selected.quantity}, meal price {rs(selected.mealPrice)}</p>
          </div>
        </div>

        <div className="bd-highest-row">
          <div>
            <p className="bd-muted">{selected.top ? `Highest bid, ${whoWon(selected.top)}` : 'No bids yet'}</p>
            <p className="bd-highest">{selected.top ? rs(selected.highest) : rs(selected.start)}</p>
          </div>
          <div className="bd-instant">
            <p className="bd-muted">Wins instantly</p>
            <p className="bd-instant-amount">{rs(selected.max)}</p>
          </div>
        </div>

        <div className="bd-range" aria-hidden="true">
          <span className="bd-range-fill" style={{ width: `${fillPercent}%` }} />
          {selected.state === 'live' && <span className="bd-range-marker" style={{ left: `${markerPercent}%` }} />}
        </div>
        <div className="bd-range-labels"><span>Starts at {rs(selected.start)}</span><span>Bids stop at 30% off</span></div>

        {selected.state === 'live' ? <form className="bd-form" onSubmit={(event) => { event.preventDefault(); submitBid(bidInput); }} noValidate>
          <label htmlFor="bd-bid-input" className="bd-label">Your bid</label>
          <div className={`bd-input-wrap ${error ? 'has-error' : ''}`}>
            <span aria-hidden="true">Rs.</span>
            <input id="bd-bid-input" type="text" inputMode="numeric" autoComplete="off" value={bidInput} onChange={(event) => { setBidInput(event.target.value); resetMessages(); }} aria-invalid={Boolean(error)} aria-describedby="bd-helper bd-error" />
          </div>
          <p id="bd-helper" className="bd-helper">Type any amount from <b>{rs(selected.minBid)}</b> to <b>{rs(selected.max)}</b></p>
          <div className="bd-quick">
            {quickAmounts.map((amount) => <button type="button" key={amount} onClick={() => { setBidInput(String(amount)); resetMessages(); }}>{rs(amount)}</button>)}
          </div>
          <button type="submit" className="bd-bid-button"><Gavel size={22} aria-hidden="true" /> {typed !== null ? `Bid ${rs(typed)}` : 'Place bid'}</button>
          <button type="button" className="bd-win-button" onClick={() => { setBidInput(String(selected.max)); submitBid(String(selected.max)); }}>Win now for {rs(selected.max)}</button>
        </form> : resultBlock()}

        <div className="bd-messages">
          <p id="bd-error" className="bd-error" role="alert">{error}</p>
          <p className="bd-success" role="status">{success}</p>
        </div>

        <h3 className="bd-bids-title">Bids so far</h3>
        {selected.bids.length ? <ul className="bd-bids">
          {selected.bids.map((bid) => <li key={bid.id} className={selected.top && bid.id === selected.top.id ? 'is-top' : ''}>
            <span>{bid.bidder}</span><span className="bd-bid-time">{clockLabel(bid.at)}</span><span className="bd-bid-amount">{rs(bid.amount)}</span>
          </li>)}
        </ul> : <p className="bd-muted bd-no-bids">No bids yet.</p>}
      </aside>

      <main className="bd-meals-area">
        <ul className="bd-meals">
          {view.map((meal) => {
            const isSelected = meal.id === selected.id;
            const closed = meal.state === 'won' || meal.state === 'ended';
            return <li key={meal.id}>
              <button type="button" className={`bd-meal ${closed ? 'is-closed' : ''}`} aria-pressed={isSelected} onClick={() => chooseMeal(meal)}>
                <Plate className="bd-meal-plate" src={meal.image} alt="" size={320} ring={ringOf(meal)} thickness={8} gap={8} color={isSelected ? '#f2b632' : '#2a7a4f'} />
                <span className="bd-meal-line"><span className="bd-meal-name">{meal.name}</span>{isSelected && <span className="bd-selected">Selected</span>}</span>
                <span className="bd-meal-line bd-muted">
                  <span>{meal.quantity}</span>
                  <span>{meal.winner ? `Won by ${whoWon(meal.winner)}` : meal.highest > 0 ? <>Highest <b>{rs(meal.highest)}</b></> : <>Starts at <b>{rs(meal.start)}</b></>}</span>
                </span>
              </button>
            </li>;
          })}
        </ul>
        <p className="bd-ring-note">The ring shows how close the highest bid is to the instant win price.</p>
      </main>
    </div>

    <footer className="bd-wrap bd-footer">
      <p>Demo: bids and customers are simulated in this browser. No payment is taken.</p>
      <button type="button" role="switch" aria-checked={demo} className="bd-switch" onClick={toggleDemo}><span className="bd-switch-track" aria-hidden="true" /> Demo mode</button>
    </footer>
  </div>;
}
