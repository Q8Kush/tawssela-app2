// Delivery prices by distance tiers, and the courier's share growing with the distance (approved Dec 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zol-pricing-'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.PUSH_DISABLED = 'true';
const { openDb, setSetting } = await import('../server/db.js');
const G = await import('../server/lib/geo.js');
const K = await import('../server/ai/knowledge.js');
openDb();

test('the approved price list: 10k / 15k / 22k / 27k / 32k, then 3k per extra km', () => {
  const city = { id: 0, base_fee: 1, per_km: 1 };
  const cases = [[0.5, 10000], [3, 10000], [3.1, 15000], [5, 15000], [5.5, 22000], [8, 22000], [8.2, 27000], [12, 27000], [12.1, 32000], [15, 32000], [15.2, 35000], [16, 35000], [20, 47000]];
  for (const [km, fee] of cases) assert.equal(G.deliveryFee(city, km), fee, `${km} km`);
});

test('the courier gets 40% up to 5 km, 50% up to 12 km, 60% beyond — every band pays after round-trip fuel', () => {
  assert.deepEqual([2, 5, 5.1, 12, 12.1, 30].map(G.courierPctFor), [40, 40, 50, 50, 60, 60]);
  const fuelPerKm = 17000 / 35; // ~17,000 SDG/L, ~35 km/L motorbike
  for (const km of [3, 5, 8, 12, 15, 20, 25]) {
    const net = (G.tierFee(km) * G.courierPctFor(km)) / 100 - 2 * km * fuelPerKm;
    assert.ok(net > 0, `${km} km: courier keeps ${Math.round(net)} after fuel`);
  }
  assert.match(K.policyNumbers().courierShare, /40% لحد 5 كم، 50% من 5 لحد 12 كم، 60% فوق 12 كم/);
  assert.match(G.pricingText(), /حتى 3 كم: 10,000/);
});

test('the owner can switch back to the per-city formula and a single share', () => {
  setSetting('delivery_pricing', { mode: 'distance' });
  setSetting('courier_delivery_share_pct', 40);
  assert.equal(G.deliveryFee({ id: 0, base_fee: 2000, per_km: 500 }, 4), 3000);
  assert.equal(G.courierPctFor(20), 40);
  assert.equal(G.pricingText(), null);
});
