import { initialSurplusListings } from './mockData.js';

// Sample data for the customer bidding page. Times are seconds since midnight, all between 9:01 and 9:06 PM.
const pm = (minute, second = 0) => 21 * 3600 + minute * 60 + second;

// [customer number, amount, time], newest first.
const SAMPLE_BIDS = {
  'chicken-biryani': [['08', 520, pm(6, 10)], ['12', 450, pm(5, 20)], ['03', 380, pm(4, 30)], ['15', 300, pm(2, 40)], ['08', 220, pm(1, 15)]],
  'chicken-kottu': [['21', 410, pm(5, 5)], ['08', 300, pm(3, 20)], ['14', 170, pm(1, 40)]],
  'seafood-fried-rice': [['05', 610, pm(6, 2)], ['17', 480, pm(4, 10)], ['12', 390, pm(2, 15)]],
  'chicken-fried-rice': [['03', 450, pm(5, 40)], ['09', 260, pm(2, 50)]],
  'beef-burger': [['14', 430, pm(5, 55)], ['07', 360, pm(4, 25)], ['21', 250, pm(3, 5)], ['09', 190, pm(1, 30)]],
  'chicken-submarine': [['15', 280, pm(4, 45)], ['06', 190, pm(2, 5)]],
  'beef-kottu': [],
  // 70% of the meal price, so this meal was won instantly and is closed.
  'egg-kottu': [['12', 490, pm(3, 30)]],
};

export const MEAL_ORDER = ['chicken-biryani', 'chicken-kottu', 'seafood-fried-rice', 'chicken-fried-rice', 'beef-burger', 'chicken-submarine', 'beef-kottu', 'egg-kottu'];

// Fresh copies, so turning demo mode on can reset the bids.
export function createMeals() {
  return MEAL_ORDER.map((dishId) => {
    const listing = initialSurplusListings.find((item) => item.dishId === dishId);
    const bids = SAMPLE_BIDS[dishId];
    return {
      id: dishId,
      name: listing.name,
      image: listing.image,
      quantity: listing.quantity,
      mealPrice: listing.referencePrice,
      bids: bids.map(([number, amount, at], index) => ({
        id: `${dishId}-${bids.length - index}`,
        bidder: `Customer #${number}`,
        amount,
        at,
        seq: bids.length - index,
        mine: false,
      })),
    };
  });
}
