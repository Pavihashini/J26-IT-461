const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

export async function fetchHealth() {
  let response;

  try {
    response = await fetch(`${API_BASE_URL}/api/health`, { cache: 'no-store' });
  } catch {
    throw new Error('The backend could not be reached.');
  }

  if (!response.ok) {
    throw new Error(`The backend returned HTTP ${response.status}.`);
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('The backend returned an invalid response.');
  }

  if (data?.status !== 'ok' || data?.service !== 'food-waste-prevention-backend') {
    throw new Error('The backend returned an unexpected health response.');
  }

  return data;
}

const TOKEN_KEY = 'rr_access_token';
let rememberSession = false;

export function getStoredToken() {
  try {
    const persistent = window.localStorage.getItem(TOKEN_KEY);
    rememberSession = Boolean(persistent);
    return persistent || window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function storeToken(token, remember = rememberSession) {
  try {
    window.localStorage.removeItem(TOKEN_KEY);
    window.sessionStorage.removeItem(TOKEN_KEY);
    rememberSession = Boolean(token && remember);
    if (token) (rememberSession ? window.localStorage : window.sessionStorage).setItem(TOKEN_KEY, token);
  } catch {
    // storage may be blocked; the session then lasts until reload
  }
}

let memoryToken = null;
const currentToken = () => memoryToken || getStoredToken();

async function requestJson(path, options = {}) {
  let response;
  const token = currentToken();
  const headers = { ...(options.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };

  try {
    response = await fetch(`${API_BASE_URL}${path}`, { cache: 'no-store', ...options, headers });
  } catch {
    throw new Error('The backend could not be reached.');
  }

  if (response.status === 401 && token && !path.startsWith('/api/auth/login')) {
    window.dispatchEvent(new Event('auth:expired'));
  }

  if (!response.ok) {
    let detail = '';
    if (response.status === 422) detail = 'Please check the details you entered.';
    try {
      const body = await response.json();
      if (typeof body?.detail === 'string') detail = body.detail;
    } catch {
      // keep the generic message
    }
    throw new Error(typeof detail === 'string' && detail ? detail : `The backend returned HTTP ${response.status}.`);
  }

  if (response.status === 204) return null;

  try {
    return await response.json();
  } catch {
    throw new Error('The backend returned an invalid response.');
  }
}

const sendJson = (path, method, body) => requestJson(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Component 02: inventory, waste risk and cost & savings (admin only).
export const fetchInventory = () => requestJson('/api/inventory/items');
export const fetchWasteRisk = () => requestJson('/api/inventory/waste-risk');
export const createInventoryItem = (payload) => sendJson('/api/inventory/items', 'POST', payload);
export const updateInventoryItem = (id, payload) => sendJson(`/api/inventory/items/${id}`, 'PATCH', payload);
export const removeInventoryItem = (id) => requestJson(`/api/inventory/items/${id}`, { method: 'DELETE' });
export const addInventoryDelivery = (id, payload) => sendJson(`/api/inventory/items/${id}/deliveries`, 'POST', payload);
export const correctInventoryBatch = (id, payload) => sendJson(`/api/inventory/batches/${id}`, 'PATCH', payload);
export const recordInventoryWaste = (payload) => sendJson('/api/inventory/waste', 'POST', payload);
export const correctWasteRecord = (id, payload) => sendJson(`/api/inventory/waste/${id}`, 'PATCH', payload);
export const fetchInventoryDishes = () => requestJson('/api/inventory/dishes');
export const cookInventoryDish = (id, payload) => sendJson(`/api/inventory/dishes/${id}/cook`, 'POST', payload);
export const fetchCostSavings = (period) => requestJson(`/api/inventory/reports/cost-savings?period=${encodeURIComponent(period)}`);

// Component 03: surplus auctions.
export const fetchPublicAuctions = () => requestJson('/api/auctions/public');
export const fetchAuctions = () => requestJson('/api/auctions');
export const placeAuctionBid = (id, amount) => sendJson(`/api/auctions/${id}/bids`, 'POST', { amount });
export const fetchManagedAuctions = () => requestJson('/api/auctions/manage');
export const fetchAuctionSuggestions = () => requestJson('/api/auctions/manage/suggestions');
export const createAuction = (payload) => sendJson('/api/auctions/manage', 'POST', payload);
export const fetchPriceAdvice = (payload) => sendJson('/api/auctions/manage/price-advice', 'POST', payload);
export const cancelAuction = (id, payload) => sendJson(`/api/auctions/manage/${id}/cancel`, 'POST', payload);
export const markAuctionCollected = (id) => requestJson(`/api/auctions/manage/${id}/collected`, { method: 'POST' });

// Opens the live connection. It only says that something changed; the page then loads the data as usual.
export function openAuctionSocket() {
  const token = currentToken();
  if (!token) return null;
  const socket = new WebSocket(`${API_BASE_URL.replace(/^http/, 'ws')}/api/auctions/live`);
  socket.addEventListener('open', () => socket.send(token));
  return socket;
}

export function fetchForecastOptions() {
  return requestJson('/api/forecast/options');
}

export function fetchWeatherForecast(restaurant_name) {
  return requestJson(`/api/forecast/weather?${new URLSearchParams({ restaurant_name })}`);
}

export function fetchDishForecast({ restaurant_name, start_date, daily_weather, holiday_dates, days }) {
  const params = new URLSearchParams({ restaurant_name, start_date, days: String(days) });
  if (daily_weather?.length) params.set('daily_weather', daily_weather.join(','));
  if (holiday_dates) params.set('holiday_dates', holiday_dates.join(','));
  return requestJson(`/api/forecast/dishes?${params}`);
}

export function fetchCustomerSuggestion({ restaurant_name, forecast_date, weather, is_holiday }) {
  const params = new URLSearchParams({ restaurant_name, forecast_date, is_holiday: String(Boolean(is_holiday)) });
  if (weather) params.set('weather', weather);
  return requestJson(`/api/forecast/customers?${params}`);
}

export function fetchConsumptionForecast(payload) {
  return requestJson('/api/forecast/consumption', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function fetchStockPlan(payload) {
  return requestJson('/api/forecast/stock-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function setSessionToken(token, remember = rememberSession) {
  memoryToken = token;
  storeToken(token, remember);
}

export function loginUser(email, password) {
  return requestJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
}

export function registerUser(fullName, email, password, profile = {}) {
  return requestJson('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...profile, full_name: fullName, email, password }),
  });
}

export function fetchCurrentUser() {
  return requestJson('/api/auth/me');
}

export const fetchAuthCapabilities = () => requestJson('/api/auth/capabilities');
export const signInWithGoogle = (credential) => requestJson('/api/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }) });
export const requestPasswordReset = (email) => requestJson('/api/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
export const resetPassword = (token, password) => requestJson('/api/auth/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password }) });
