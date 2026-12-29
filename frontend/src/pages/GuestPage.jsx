import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import BrandMark from '../components/BrandMark.jsx';
import { categoryOf, clockTime, countdown, imageOf, portionText, rs, secondsUntil } from '../data/auctions.js';
import useAuctionFeed from '../hooks/useAuctionFeed.js';
import { fetchPublicAuctions } from '../services/api.js';
import { Plate } from './HomePage.jsx';
import './GuestPage.css';

const URGENT_SECONDS = 200;

const isLive = (listing) => listing.state === 'live';
const priceOf = (listing) => listing.highest_bid ?? listing.starting_price;
const endOf = (listing) => new Date(isLive(listing) ? listing.closes_at : listing.opens_at).getTime();

const SORTS = {
  closing: { label: 'Closing first', compare: (a, b) => isLive(b) - isLive(a) || endOf(a) - endOf(b) },
  lowest: { label: 'Lowest price', compare: (a, b) => priceOf(a) - priceOf(b) },
  highest: { label: 'Highest price', compare: (a, b) => priceOf(b) - priceOf(a) },
};

function PriceText({ listing }) {
  return listing.highest_bid !== null
    ? <>Highest bid <b>{rs(listing.highest_bid)}</b></>
    : <>Starts at <b>{rs(listing.starting_price)}</b></>;
}

export default function GuestPage({ onNavigate }) {
  const { data, error, now } = useAuctionFeed(fetchPublicAuctions, { live: false }); // guests have no sign-in for the live connection
  const [chosenCategory, setCategory] = useState('All');
  const [sort, setSort] = useState('closing');

  const openMeals = data?.listings ?? [];
  const categories = [...new Set(openMeals.map((listing) => categoryOf(listing.item_name)))];
  const category = categories.includes(chosenCategory) ? chosenCategory : 'All'; // its last meal may have closed
  const left = (listing) => secondsUntil(endOf(listing), now);
  const isUrgent = (listing) => isLive(listing) && left(listing) < URGENT_SECONDS;
  const timeText = (listing) => (isLive(listing) ? `${countdown(left(listing))} left` : `opens ${clockTime(listing.opens_at)}`);
  const ringOf = (listing) => (isLive(listing) ? Math.min(1, Math.max(0, (new Date(listing.closes_at) - now) / (new Date(listing.closes_at) - new Date(listing.opens_at)))) : 1);

  const shown = openMeals
    .filter((listing) => category === 'All' || categoryOf(listing.item_name) === category)
    .sort((a, b) => SORTS[sort].compare(a, b) || a.id - b.id);
  const featured = [...openMeals].sort(SORTS.closing.compare)[0];

  return <div className="gp-page">
    <section className="gp-hero">
      <header className="gp-header">
        <button type="button" className="gp-brand" onClick={() => onNavigate('home')} aria-label="SmartPlate home">
          <BrandMark />
          <span>SmartPlate</span>
        </button>
        <div className="gp-header-actions">
          <button type="button" className="gp-signin" onClick={() => onNavigate('user-login')}>Sign in</button>
          <button type="button" className="gp-btn gp-btn-yellow" onClick={() => onNavigate('user-register')}>Create account</button>
        </div>
      </header>

      <div className="gp-hero-copy">
        <h1>Fresh meals,<br />looking for a bidder.</h1>
        <p>Look around freely. You only need an account to bid.</p>
      </div>

      {featured && <div className="gp-hero-visual">
        <Plate className="gp-hero-plate" src={imageOf(featured.item_name)} alt="" size={600} ring={ringOf(featured)} thickness={14} gap={24} color="#f2b632" track="#2b5b46" />
        <div className="gp-float">
          <span className="gp-float-name">{featured.item_name}</span>
          <strong>{rs(priceOf(featured))}</strong>
          <span className="gp-float-note">{featured.highest_bid !== null ? 'Highest bid' : 'Starting price'}, {timeText(featured)}</span>
        </div>
      </div>}
    </section>

    <main className="gp-main">
      <div className="gp-wrap">
        <div className="gp-toolbar">
          <div className="gp-filters" role="group" aria-label="Meal categories">
            <button type="button" aria-pressed={category === 'All'} onClick={() => setCategory('All')}>All {openMeals.length}</button>
            {categories.map((item) => <button type="button" key={item} aria-pressed={category === item} onClick={() => setCategory(item)}>{item}</button>)}
          </div>
          <div className="gp-sort">
            <label htmlFor="gp-sort-select" className="gp-sr-only">Sort meals</label>
            <select id="gp-sort-select" value={sort} onChange={(event) => setSort(event.target.value)}>
              {Object.entries(SORTS).map(([key, option]) => <option key={key} value={key}>{option.label}</option>)}
            </select>
            <ChevronDown size={18} aria-hidden="true" />
          </div>
        </div>

        <p className="gp-sr-only" aria-live="polite">{shown.length} {shown.length === 1 ? 'meal' : 'meals'} shown{category === 'All' ? '' : ` in ${category}`}</p>

        <ul className="gp-meals">
          {shown.map((listing) => <li key={listing.id}>
            <button type="button" className="gp-meal" onClick={() => onNavigate('user-login')} aria-label={`${listing.item_name}, ${listing.highest_bid !== null ? 'highest bid' : 'starts at'} ${rs(priceOf(listing))}, ${timeText(listing)}. Sign in to bid`}>
              <Plate className="gp-meal-plate" src={imageOf(listing.item_name)} alt="" size={320} ring={ringOf(listing)} thickness={8} gap={8} color={isUrgent(listing) ? '#c43a2c' : '#2a7a4f'} />
              <span className="gp-meal-line">
                <span className="gp-meal-name">{listing.item_name}</span>
                <span className={`gp-meal-time ${isUrgent(listing) ? 'is-urgent' : ''}`}>{isLive(listing) ? countdown(left(listing)) : clockTime(listing.opens_at)}</span>
              </span>
              <span className="gp-meal-line gp-meal-sub">
                <span>{portionText(listing.portions)}</span>
                <span><PriceText listing={listing} /></span>
              </span>
            </button>
          </li>)}
        </ul>

        {shown.length === 0 && <p className="gp-note" role="status">{error ? 'The meals could not be loaded. Please try again in a moment.' : data ? 'No meals are up for bidding right now. New ones usually open at 9:00 PM.' : 'Loading meals…'}</p>}
      </div>
    </main>
  </div>;
}
