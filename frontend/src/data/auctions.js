import { formatHMS } from '../utils.js';
import { restaurantMenu } from './restaurantMenu.js';

export const START_SHARE = 0.2;
export const MAXIMUM_SHARE = 0.7;

const byName = new Map(restaurantMenu.map((dish) => [dish.name.toLowerCase(), dish]));

export const menuDish = (name) => byName.get(String(name).toLowerCase());
export const imageOf = (name) => menuDish(name)?.image || '/smartplate-logo.svg';
export const categoryOf = (name) => menuDish(name)?.category || 'Other';

export const rs = (amount) => `Rs. ${Math.round(amount).toLocaleString('en-US')}`;
export const portionText = (count) => `${count} ${count === 1 ? 'portion' : 'portions'}`;
export const clockTime = (value) => new Date(value).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export const dayAndTime = (value) => `${new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${clockTime(value)}`;
export const secondsUntil = (value, now) => Math.max(0, Math.ceil((new Date(value).getTime() - now) / 1000));
export const countdown = (seconds) => formatHMS(seconds).replace(/^0/, '');

// How far the highest bid is from the starting price (0) to the price that wins at once (1).
export const bidShare = (listing) => (listing.highest_bid === null ? 0
  : Math.min(1, Math.max(0.02, (listing.highest_bid - listing.starting_price) / (listing.maximum_price - listing.starting_price))));
