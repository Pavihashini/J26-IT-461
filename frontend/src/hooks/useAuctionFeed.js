import { useCallback, useEffect, useRef, useState } from 'react';
import { openAuctionSocket } from '../services/api.js';

const REFRESH_MS = 10000; // also refreshes without the live connection, so the page never gets stuck
const RETRY_MS = 3000;

/* Loads auctions and keeps them current: at once when the server says something changed, exactly when an
   auction opens or closes, and every few seconds in any case. `now` follows the server's clock, so a wrong
   clock on this computer does not change the countdown. */
export default function useAuctionFeed(fetcher, { live = true } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const offset = useRef(0);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    const request = ++latest.current;
    try {
      const asked = Date.now();
      const result = await fetcher();
      if (request !== latest.current) return; // a newer answer is on its way
      offset.current = new Date(result.server_time).getTime() - (asked + Date.now()) / 2;
      setNow(Date.now() + offset.current);
      setData(result);
      setError('');
    } catch (failure) {
      if (request === latest.current) setError(failure.message);
    }
  }, [fetcher]);

  useEffect(() => {
    reload();
    const refresh = window.setInterval(reload, REFRESH_MS);
    const tick = window.setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => { latest.current += 1; window.clearInterval(refresh); window.clearInterval(tick); };
  }, [reload]);

  useEffect(() => {
    if (!live) return undefined;
    let socket = null;
    let retry = null;
    let stopped = false;
    const connect = () => {
      socket = openAuctionSocket();
      if (!socket) return;
      socket.addEventListener('message', (event) => {
        setConnected(true);
        if (JSON.parse(event.data).type === 'changed') reload();
      });
      socket.addEventListener('close', () => {
        setConnected(false);
        if (!stopped) retry = window.setTimeout(connect, RETRY_MS);
      });
    };
    connect();
    return () => { stopped = true; window.clearTimeout(retry); socket?.close(); };
  }, [live, reload]);

  // Load again just after the next opening or closing time.
  useEffect(() => {
    if (!data) return undefined;
    const current = Date.now() + offset.current;
    const loadedAt = new Date(data.server_time).getTime();
    const times = data.listings
      .filter((listing) => listing.state === 'upcoming' || listing.state === 'live')
      .map((listing) => new Date(listing.state === 'upcoming' ? listing.opens_at : listing.closes_at).getTime())
      .filter((time) => time > loadedAt);
    if (!times.length) return undefined;
    const timer = window.setTimeout(reload, Math.max(0, Math.min(...times) - current) + 250);
    return () => window.clearTimeout(timer);
  }, [data, reload]);

  return { data, error, connected, now, reload };
}
