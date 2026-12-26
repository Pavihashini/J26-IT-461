// Guide prices in LKR from the project's dataset files (price reference, October 2026). Published = from a published price list. Estimate = a planning guess. Not live prices.
// Names and units are the ones the planner uses. The price is per kg unless another unit is given.
const published = (price, unit = 'kg') => ({ price, unit, kind: 'published' });
const estimate = (price, unit = 'kg') => ({ price, unit, kind: 'estimate' });

export const MARKET_PRICES = {
  Banana: published(258.26),
  Beef: published(3023.08),
  'Big onion': published(315.61),
  Bread: published(135.56, 'loaf_450g'),
  Carrot: published(406.9),
  Chicken: published(1395.83),
  Coconut: published(170.44, 'piece'),
  Cucumber: published(205.94),
  Egg: published(35.85, 'piece'),
  'Green beans': published(556.55),
  'Nadu rice': published(224.24),
  Papaya: published(225.38),
  Potato: published(458.75),
  Pumpkin: published(271.94),
  'Red dhal / parippu': published(332.11),
  'Samba rice': published(241.14),
  Sugar: published(251.9),
  Tomato: published(512.59),

  'Coconut milk': estimate(500, 'litre'),
  'Coconut oil': estimate(950, 'litre'),
  'Fish (mixed, planning proxy)': estimate(1200),
  'Fresh milk': estimate(500, 'litre'),
  Garlic: estimate(900),
  Ginger: estimate(1200),
  'Green chilli': estimate(800),
  Lime: estimate(700),
  Pork: estimate(1800),
  'Red onion': estimate(450),
  'Red rice': estimate(230),
  Salt: estimate(120),
  Tea: estimate(2500),
  'Wheat flour': estimate(220),
};
