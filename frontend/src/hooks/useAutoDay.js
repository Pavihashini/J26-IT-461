import { useCallback, useEffect, useRef, useState } from 'react';
import { isoDaysFromNow, todayISO } from '../data/mockData.js';
import { countsAsHoliday } from '../data/holidays.js';
import { fetchWeatherForecast } from '../services/api.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// Calls back every minute and when the user returns to the page.
function useTick(callback) {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => {
    const run = () => { if (!document.hidden) latest.current(); };
    const timer = setInterval(run, MINUTE);
    document.addEventListener('visibilitychange', run);
    window.addEventListener('focus', run);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', run); window.removeEventListener('focus', run); };
  }, []);
}

// The planned day is tomorrow and moves on at midnight, until the user picks another day. A picked day that has passed is dropped.
export function usePlannedDate() {
  const [today, setToday] = useState(todayISO);
  const [picked, setPicked] = useState(null);
  useTick(() => setToday(todayISO()));
  const tomorrow = isoDaysFromNow(1);
  const date = picked && picked >= today ? picked : tomorrow;
  const setDate = useCallback((value) => setPicked(value === isoDaysFromNow(1) ? null : value), []);
  return [date, setDate];
}

// The weather of each day for one restaurant: the user's own choice for all days, else the live forecast.
// sourceFor(date): 'own', 'loading', 'forecast', 'none' (no forecast for that day) or 'error'.
export function useWeather(restaurant, enabled, fallback) {
  const [own, setOwn] = useState(null);
  const [answer, setAnswer] = useState({ restaurant: '', status: 'idle', byDate: {}, at: 0 });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !restaurant) return undefined;
    let stale = false;
    // A new restaurant or a new try after an error shows "loading"; an hourly refresh keeps the old answer meanwhile.
    setAnswer((last) => (last.restaurant === restaurant && last.status === 'ready' ? last : { restaurant, status: 'loading', byDate: {}, at: 0 }));
    fetchWeatherForecast(restaurant)
      .then((data) => { if (!stale) setAnswer({ restaurant, status: 'ready', byDate: Object.fromEntries(data.days.map((day) => [day.date, day])), at: Date.now() }); })
      .catch(() => { if (!stale) setAnswer((last) => (last.status === 'ready' ? { ...last, at: Date.now() } : { restaurant, status: 'error', byDate: {}, at: Date.now() })); });
    return () => { stale = true; };
  }, [enabled, restaurant, attempt]);

  useTick(() => { if (enabled && answer.at && Date.now() - answer.at > HOUR) setAttempt((value) => value + 1); });

  const status = answer.restaurant === restaurant ? answer.status : 'loading';
  const sourceFor = (date) => {
    if (own) return 'own';
    if (status === 'error') return 'error';
    if (status !== 'ready') return 'loading';
    return answer.byDate[date] ? 'forecast' : 'none';
  };
  return {
    sourceFor,
    weatherFor: (date) => own || answer.restaurant === restaurant && answer.byDate[date]?.weather || fallback,
    choose: setOwn,
    useForecast: () => setOwn(null),
    retry: () => setAttempt((value) => value + 1),
  };
}

// Holiday or not, for each day: the user's own choice for that day, else the calendar. Every day keeps its own choice.
export function useHoliday() {
  const [own, setOwn] = useState({});
  return {
    isOwn: (date) => date in own,
    isHoliday: (date) => own[date] ?? countsAsHoliday(date),
    choose: (date, value) => setOwn((last) => ({ ...last, [date]: value })),
    useCalendar: (date) => setOwn((last) => { const next = { ...last }; delete next[date]; return next; }),
  };
}
