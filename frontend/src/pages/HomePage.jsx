import React, { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import BrandMark from '../components/BrandMark.jsx';
import { initialSurplusListings } from '../data/mockData.js';
import './HomePage.css';

const FORECAST = [
  { name: 'Chicken fried rice', value: 55 },
  { name: 'Chicken burger', value: 42 },
  { name: 'Egg fried rice', value: 40 },
  { name: 'Chicken biryani', value: 39 },
];

const RISKS = [
  { name: 'Chicken breast', left: '1 day left', level: 'High' },
  { name: 'Tomatoes', left: '2 days left', level: 'High' },
  { name: 'Eggs', left: '3 days left', level: 'Medium' },
  { name: 'Kottu roti', left: '3 days left', level: 'Medium' },
];

const MEAL_IDS = ['chicken-fried-rice', 'chicken-biryani', 'seafood-fried-rice', 'chicken-submarine'];
const AUCTION_SECONDS = 600;

const openListings = initialSurplusListings.filter((listing) => listing.status === 'open');
const findOpen = (dishId) => openListings.find((listing) => listing.dishId === dishId);
const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const formatRs = (amount) => `Rs. ${amount.toLocaleString('en-US')}`;
const ringOf = (listing) => Math.min(1, Math.max(0, listing.remainingSeconds / AUCTION_SECONDS));
const photoOf = (dishId) => `/images/menu-${dishId}.jpg`;

/* A circular photo inside an SVG progress ring. The ring starts at 12 o'clock and has rounded ends. */
export function Plate({ src, alt = '', size, ring, thickness, gap, color = '#2a7a4f', track = '#dbe3de', className = '' }) {
  const radius = (size - thickness) / 2;
  const centre = size / 2;
  const inset = ((thickness + gap) / size) * 100;
  return <div className={`hp-plate ${className}`.trim()}>
    <svg className="hp-plate-ring" viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false">
      <circle cx={centre} cy={centre} r={radius} fill="none" stroke={track} strokeWidth={thickness} />
      {ring > 0 && <circle cx={centre} cy={centre} r={radius} fill="none" stroke={color} strokeWidth={thickness} strokeLinecap="round" pathLength="100" strokeDasharray={`${ring * 100} 100`} transform={`rotate(-90 ${centre} ${centre})`} />}
    </svg>
    <img className="hp-plate-photo" src={src} alt={alt} style={{ top: `${inset}%`, left: `${inset}%`, width: `${100 - 2 * inset}%`, height: `${100 - 2 * inset}%` }} decoding="async" />
  </div>;
}

export default function HomePage({ onNavigate }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null);
  const header = useRef(null);

  const go = (view) => { setMenuOpen(false); onNavigate(view); };
  const scrollTo = (event, id) => {
    event.preventDefault();
    setMenuOpen(false);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') { setMenuOpen(false); menuButton.current?.focus(); }
    };
    const onOutsideClick = (event) => {
      if (!header.current?.contains(event.target)) setMenuOpen(false);
    };
    const media = window.matchMedia('(min-width: 901px)');
    const onResize = () => { if (media.matches) setMenuOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutsideClick);
    media.addEventListener('change', onResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutsideClick);
      media.removeEventListener('change', onResize);
    };
  }, [menuOpen]);

  const kottu = findOpen('chicken-kottu');
  const meals = MEAL_IDS.map(findOpen).filter(Boolean);

  return <div className="hp-page" id="top">
    <section className="hp-hero">
      <header className="hp-header" ref={header}>
        <a className="hp-brand" href="#top" aria-label="SmartPlate home" onClick={(event) => scrollTo(event, 'top')}>
          <BrandMark />
          <span>SmartPlate</span>
        </a>
        <nav id="hp-menu" className={`hp-nav ${menuOpen ? 'is-open' : ''}`} aria-label="Website navigation">
          <a href="#how" onClick={(event) => scrollTo(event, 'how')}>How it works</a>
          <a href="#tonight" onClick={(event) => scrollTo(event, 'tonight')}>Tonight's surplus</a>
          <button type="button" onClick={() => go('admin-login')}>For restaurants</button>
          <button type="button" className="hp-nav-signin" onClick={() => go('user-login')}>Sign in</button>
        </nav>
        <div className="hp-actions">
          <button type="button" className="hp-signin" onClick={() => go('user-login')}>Sign in</button>
          <button type="button" className="hp-btn hp-btn-yellow" onClick={() => go('user-register')}>Register</button>
          <button type="button" className="hp-menu-toggle" ref={menuButton} aria-expanded={menuOpen} aria-controls="hp-menu" aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} onClick={() => setMenuOpen((open) => !open)}>
            {menuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </header>

      <div className="hp-hero-copy">
        <h1>Cook what sells.<br />Rescue the rest.</h1>
        <p>SmartPlate forecasts tomorrow's orders, warns you before ingredients expire, and auctions surplus meals to people nearby.</p>
        <div className="hp-hero-buttons">
          <button type="button" className="hp-btn hp-btn-yellow" onClick={() => go('admin-login')}>Open restaurant dashboard</button>
          <button type="button" className="hp-btn hp-btn-outline-light" onClick={() => go('guest')}>Find surplus meals</button>
        </div>
      </div>

      <div className="hp-hero-visual">
        <Plate className="hp-hero-plate" src="/images/menu-mutton-biryani.jpg" alt="Mutton biryani" size={760} ring={0.72} thickness={14} gap={22} color="#f2b632" track="#2b5b46" />
        <div className="hp-float hp-float-top"><span>Forecast for tomorrow</span><strong>19 portions</strong></div>
        <div className="hp-float hp-float-bottom"><span>Mutton in stock</span><strong>6 kg, 2 days left</strong></div>
      </div>
    </section>

    <section className="hp-section hp-how" id="how">
      <div className="hp-wrap">
        <h2 className="hp-title">Prevent waste first. Recover value from what's left.</h2>
        <div className="hp-columns">
          <article className="hp-column">
            <h3>1. Forecast</h3>
            <p>See how many portions of each dish to prepare before the kitchen opens.</p>
            <ul className="hp-bars">
              {FORECAST.map((row) => <li key={row.name}>
                <span>{row.name}</span>
                <span className="hp-bar-track">
                  <span className="hp-bar" style={{ width: `calc((100% - 40px) * ${row.value / FORECAST[0].value})` }} />
                  <strong>{row.value}</strong>
                </span>
              </li>)}
            </ul>
          </article>
          <article className="hp-column">
            <h3>2. Detect</h3>
            <p>Get a clear list of ingredients to cook first, ranked by waste risk.</p>
            <ul className="hp-risks">
              {RISKS.map((row) => <li key={row.name}>
                <span className="hp-risk-name">{row.name}</span>
                <span className="hp-risk-left">{row.left}</span>
                <span className={`hp-badge hp-badge-${row.level.toLowerCase()}`}>{row.level}</span>
              </li>)}
            </ul>
          </article>
          <article className="hp-column">
            <h3>3. Recover</h3>
            <p>List unavoidable surplus. The highest bid wins when the timer ends.</p>
            {kottu && <div className="hp-recover">
              <Plate className="hp-recover-plate" src={photoOf(kottu.dishId)} alt={kottu.name} size={148} ring={ringOf(kottu)} thickness={6} gap={6} color="#f2b632" />
              <div className="hp-recover-text">
                <span className="hp-recover-name">{kottu.name}</span>
                <strong>{formatRs(kottu.highestBid || kottu.referencePrice)}</strong>
                <span className="hp-muted">{kottu.highestBid ? 'Highest bid' : 'Starting price'}</span>
                <span className="hp-muted">{formatTime(kottu.remainingSeconds)} left</span>
              </div>
            </div>}
          </article>
        </div>
      </div>
    </section>

    <section className="hp-section hp-tonight" id="tonight">
      <div className="hp-wrap">
        <div className="hp-tonight-head">
          <h2 className="hp-title">Tonight's surplus</h2>
          <button type="button" className="hp-btn hp-btn-outline" onClick={() => go('guest')}>See all {openListings.length} meals</button>
        </div>
        <ul className="hp-meals">
          {meals.map((meal) => <li key={meal.id}>
            <button type="button" className="hp-meal" onClick={() => go('guest')}>
              <Plate className="hp-meal-plate" src={photoOf(meal.dishId)} alt="" size={320} ring={ringOf(meal)} thickness={8} gap={8} />
              <span className="hp-meal-line"><strong>{meal.name}</strong><span>{formatTime(meal.remainingSeconds)}</span></span>
              <span className="hp-meal-line hp-muted"><span>{meal.quantity}</span><span>{meal.highestBid ? `Highest bid ${formatRs(meal.highestBid)}` : `Starts at ${formatRs(meal.referencePrice)}`}</span></span>
            </button>
          </li>)}
        </ul>
        <p className="hp-note">Figures on this page are sample data.</p>
      </div>
    </section>

    <section className="hp-band">
      <div className="hp-wrap hp-band-inner">
        <h2>Plan tomorrow's kitchen today.</h2>
        <div className="hp-band-buttons">
          <button type="button" className="hp-btn hp-btn-forest" onClick={() => go('admin-login')}>Open restaurant dashboard</button>
          <button type="button" className="hp-btn hp-btn-outline-dark" onClick={() => go('user-register')}>Create customer account</button>
        </div>
      </div>
    </section>
  </div>;
}
