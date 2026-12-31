import React from 'react';
import { countsAsHoliday, hasHolidayList, holidayName } from '../data/holidays.js';
import { isoDaysFromNow, todayISO } from '../data/mockData.js';

// Short lines under the Date and Weather fields: what was filled in automatically, and the way back to it.
export function DateNote({ date, onAuto, linkClass }) {
  if (date === isoDaysFromNow(1)) return <>Tomorrow, set automatically.</>;
  return <>{date === todayISO() ? 'Today.' : 'Your date.'} <button type="button" className={linkClass} onClick={onAuto}>Use tomorrow</button></>;
}

export function WeatherNote({ weather, date, value, linkClass }) {
  const source = weather.sourceFor(date);
  if (source === 'loading') return <>Getting the weather forecast{'\u2026'}</>;
  if (source === 'forecast') return <>From the live forecast (<a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>).</>;
  if (source === 'own') return <>Your choice. <button type="button" className={linkClass} onClick={weather.useForecast}>Use the forecast</button></>;
  if (source === 'none') return <>No forecast for this day yet. Using {value}, or choose one.</>;
  return <>Could not get the forecast. Using {value}, or choose one. <button type="button" className={linkClass} onClick={weather.retry}>Try again</button></>;
}

export function HolidayNote({ holiday, date, linkClass }) {
  const name = holidayName(date);
  if (holiday.isOwn(date)) return <>{name ? `${name}. ` : ''}Your choice. <button type="button" className={linkClass} onClick={() => holiday.useCalendar(date)}>Use the calendar</button></>;
  if (name) return <>{name}, {countsAsHoliday(date) ? 'set automatically.' : 'planned as a normal day.'}</>;
  return hasHolidayList(date) ? <>No holiday on this day.</> : <>No holiday list for this year yet.</>;
}
