// Run from the frontend folder: node --test tests/plannerStock.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { ownDishPlan, plannerStock } from '../src/data/plannerStock.js';

const DAY = '2027-01-02';
const batch = (quantity, expiry, extra = {}) => ({ quantity_remaining: quantity, expiry_date: expiry, expired: false, purchase_cost_per_unit: 100, ...extra });
const item = (id, name, unit, ...batches) => ({ id, name, unit, batches });
const need = (id, name, unit, perPortion, active = true) => ({ id, name, unit, perPortion, active });
const INGREDIENTS = [{ name: 'Chicken', unit: 'kg' }, { name: 'Egg', unit: 'piece' }, { name: 'Nadu rice', unit: 'kg' }];
const rice = need(1, 'Raw rice', 'kg', 0.2);
const egg = need(2, 'Eggs', 'unit', 2);
const chicken = need(3, 'Chicken breast', 'kg', 0.1);
const eggRice = { name: 'Egg fried rice', needs: [rice, egg] };
const chickenRice = { name: 'Chicken fried rice', needs: [rice, chicken] };
const portions = (plan) => Object.fromEntries(plan.dishes.map((dish) => [dish.dish, dish.max_portions]));
const STOCK = [item(1, 'Raw rice', 'kg', batch(4, '2027-05-01')), item(2, 'Eggs', 'unit', batch(25, '2027-01-02')), item(3, 'Chicken breast', 'kg', batch(13.6, '2026-12-31', { expired: true }))];

test('items whose names match no planner ingredient still count', () => {
  assert.deepEqual(portions(ownDishPlan([eggRice], STOCK, DAY, INGREDIENTS)), { 'Egg fried rice': 12 });
});

test('expired stock, and stock that expires before the day, never counts', () => {
  const plan = ownDishPlan([eggRice, chickenRice], STOCK, DAY, INGREDIENTS);
  assert.equal(portions(plan)['Chicken fried rice'], 0);
  assert.deepEqual(plan.dishes[1].to_buy, [{ ingredient: 'Chicken breast', quantity: 1, unit: 'kg' }]);
  assert.equal(portions(ownDishPlan([eggRice], STOCK, '2027-01-03', INGREDIENTS))['Egg fried rice'], 0);
});

test('stock without an expiry date counts but is not expiring soon', () => {
  const plan = ownDishPlan([chickenRice], [STOCK[0], item(3, 'Chicken breast', 'kg', batch(1, null))], DAY, INGREDIENTS);
  assert.equal(portions(plan)['Chicken fried rice'], 10);
  assert.deepEqual(plan.expiring, {});
});

test('a typed amount replaces the stock of the matching item', () => {
  assert.equal(portions(ownDishPlan([eggRice], STOCK, DAY, INGREDIENTS, { Egg: '6' }))['Egg fried rice'], 3);
  assert.equal(portions(ownDishPlan([eggRice], STOCK, DAY, INGREDIENTS, { Egg: '' }))['Egg fried rice'], 0);
  const more = ownDishPlan([chickenRice, eggRice], STOCK, DAY, INGREDIENTS, { Chicken: '0.5', Egg: '30' });
  assert.deepEqual(portions(more), { 'Egg fried rice': 15, 'Chicken fried rice': 5 });
  assert.equal(more.expiring.Eggs.amount, 25); // the 5 above the stock have no known date
});

test('a removed ingredient means 0 portions, and a dish without a recipe is left out', () => {
  const plan = ownDishPlan([{ name: 'A', needs: [{ ...rice, active: false }] }, { name: 'B', needs: [] }], STOCK, DAY);
  assert.deepEqual(portions(plan), { A: 0 });
});

test('amounts to buy are rounded up, and the stock is not changed', () => {
  const before = JSON.stringify(STOCK);
  const plan = ownDishPlan([{ name: 'A', needs: [need(1, 'Raw rice', 'kg', 0.4512), need(2, 'Eggs', 'unit', 2.55)] }], STOCK, DAY, INGREDIENTS, { Egg: '1' });
  assert.deepEqual(plan.dishes[0].to_buy.map((entry) => entry.quantity), [0.52, 25]);
  assert.equal(JSON.stringify(STOCK), before);
});

test('the stock sent for What to buy is matched as before', () => {
  const { amounts, unmatched } = plannerStock(INGREDIENTS, STOCK, DAY);
  assert.deepEqual([amounts.Egg.amount, amounts.Chicken.amount, amounts.Chicken.expired], [25, 0, 13.6]);
  assert.deepEqual(unmatched.map((entry) => entry.name), ['Raw rice']);
});
