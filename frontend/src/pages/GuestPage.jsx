import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import BrandMark from '../components/BrandMark.jsx';
import { initialSurplusListings } from '../data/mockData.js';
import { Plate } from './HomePage.jsx';
import './GuestPage.css';

const AUCTION_SECONDS = 600;
const URGENT_SECONDS = 200;

const openMeals = initialSurplusListings.filter((listing) => listing.status === 'open');
const categories = [...new Set(openMeals.map((listing) => listing.category))];

const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const formatRs = (amount) => `Rs. ${amount.toLocaleString('en-US')}`;
const priceOf = (listing) => (listing.highestBid > 0 ? listing.highestBid : listing.referencePrice);
const ringOf = (listing) => Math.min(1, Math.max(0, listing.remainingSeconds / AUCTION_SECONDS));
const isUrgent = (listing) => listing.remainingSeconds < URGENT_SECONDS;

const SORTS = {
  closing: { label: 'Closing first', compare: (a, b) => a.remainingSeconds - b.remainingSeconds },
  lowest: { label: 'Lowest price', compare: (a, b) => priceOf(a) - priceOf(b) },
  highest: { label: 'Highest price', compare: (a, b) => priceOf(b) - priceOf(a) },
};

function PriceText({ listing }) {
  return listing.highestBid > 0
    ? <>Highest bid <b>{formatRs(listing.highestBid)}</b></>
    : <>Starts at <b>{formatRs(listing.referencePrice)}</b></>;
}

export default function GuestPage({ onNavigate }) {
  const [category, setCategory] = useState('All');
  const [sort, setSort] = useState('closing');

  const featured = openMeals.find((listing) => listing.dishId === 'chicken-biryani') || openMeals[0];
  const shown = (category === 'All' ? openMeals : openMeals.filter((listing) => listing.category === category))
    .map((listing, index) => ({ listing, index }))
    .sort((a, b) => SORTS[sort].compare(a.listing, b.listing) || a.index - b.index)
    .map(({ listing }) => listing);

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
        <Plate className="gp-hero-plate" src={featured.image} alt="" size={600} ring={ringOf(featured)} thickness={14} gap={24} color="#f2b632" track="#2b5b46" />
        <div className="gp-float">
          <span className="gp-float-name">{featured.name}</span>
          <strong>{formatRs(priceOf(featured))}</strong>
          <span className="gp-float-note">{featured.highestBid > 0 ? 'Highest bid' : 'Starting price'}, {formatTime(featured.remainingSeconds)} left</span>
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
            <button type="button" className="gp-meal" onClick={() => onNavigate('user-login')} aria-label={`${listing.name}, ${listing.highestBid > 0 ? 'highest bid' : 'starts at'} ${formatRs(priceOf(listing))}, ${formatTime(listing.remainingSeconds)} left. Sign in to bid`}>
              <Plate className="gp-meal-plate" src={listing.image} alt="" size={320} ring={ringOf(listing)} thickness={8} gap={8} color={isUrgent(listing) ? '#c43a2c' : '#2a7a4f'} />
              <span className="gp-meal-line">
                <span className="gp-meal-name">{listing.name}</span>
                <span className={`gp-meal-time ${isUrgent(listing) ? 'is-urgent' : ''}`}>{formatTime(listing.remainingSeconds)}</span>
              </span>
              <span className="gp-meal-line gp-meal-sub">
                <span>{listing.quantity}</span>
                <span><PriceText listing={listing} /></span>
              </span>
            </button>
          </li>)}
        </ul>

        <p className="gp-note">Meals, prices and times on this page are sample data.</p>
      </div>
    </main>
  </div>;
}
