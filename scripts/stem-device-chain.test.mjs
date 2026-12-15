import test from 'node:test';
import assert from 'node:assert/strict';
import { CHARTS } from './stem-device-charts.mjs';
import { DEVICE_TYPES, chainActive, chainValue, createDevice, deviceForKey, legacyChain, normalizeChain } from './stem-device-chain.mjs';

// The FX engine and EQ are page globals; these stand-ins carry only what the chain reads.
globalThis.SCTempoEffects = { EFFECT_NAMES: ['reverb', 'delay', 'flanger', 'phaser', 'bitcrusher', 'saturation'], REVERB_ROOMS: { hall: 1, plate: 1 }, DEFAULTS: {} };
globalThis.SCParametricEQ = {
  normalize: value => ({ enabled: value?.enabled !== false, hardClip: false, bands: value?.bands || [] }),
  validate: value => ({ enabled: value?.enabled !== false, hardClip: false, bands: value?.bands || [] }),
  isActive: value => (value?.bands || []).some(band => band.gain !== 0 || band.type !== 'peaking'),
};

test('every device type has a label, an icon, a known family and a node factory', () => {
  for (const [type, spec] of Object.entries(DEVICE_TYPES)) {
    assert.ok(spec.label && spec.icon, type);
    assert.equal(typeof spec.create, 'function', type);
    assert.ok(['eq', 'dynamics', 'drive', 'space', 'modulation'].includes(spec.category), type);
  }
});

test('every device type has a chart whose drag axes are its own params', () => {
  for (const [type, spec] of Object.entries(DEVICE_TYPES)) {
    if (spec.chart === 'limiter') continue;
    const chart = CHARTS[spec.chart];
    assert.ok(chart, type);
    for (const key of [chart.x, chart.y].filter(Boolean)) assert.ok(spec.params.some(item => item.key === key && !item.options && !item.toggle), `${type}.${key}`);
  }
});

test('the limiter shows Fruity Limiter\'s controls first, in its order', () => {
  assert.deepEqual(DEVICE_TYPES.compressor.params.slice(0, 6).map(item => item.label), ['Gain', 'Sat', 'Ceil', 'Att', 'Rel', 'Sustain']);
  assert.deepEqual([...new Set(DEVICE_TYPES.compressor.params.map(item => item.group))], ['Loudness', 'Envelope', 'Comp', 'Output']);
});

test('normalizeChain keeps order, clamps parameters and drops unknown or duplicate devices', () => {
  const limiter = createDevice('compressor', { threshold: -200, ratio: 4.04, limit: false });
  const reverb = createDevice('reverb', { mix: 150, reverbRoom: 'nowhere' });
  const chain = normalizeChain([reverb, { id: 'x', type: 'future-device', params: {} }, limiter, { ...limiter }, null]);
  assert.deepEqual(chain.map(device => device.type), ['reverb', 'compressor']);
  assert.deepEqual(normalizeChain([{ id: 'x', type: 'constructor' }]), []);
  assert.equal(chain[0].params.mix, 100);
  assert.equal(chain[0].params.reverbRoom, 'hall');
  assert.equal(chain[1].params.threshold, -60);
  assert.equal(chain[1].params.ratio, 4);
  assert.equal(chain[1].params.limit, false);
  assert.equal(chain[1].on, true);
});

test('automation keys map to the first device of their type', () => {
  assert.deepEqual(deviceForKey('delay'), { type: 'delay', param: 'mix' });
  assert.deepEqual(deviceForKey('reverbSize'), { type: 'reverb', param: 'reverbSize' });
  assert.equal(deviceForKey('gain'), null);
  const chain = [createDevice('delay', { mix: 20 }), createDevice('delay', { mix: 80 })];
  assert.equal(chainValue(chain, 'delay'), 20);
  chain[0].on = false;
  assert.equal(chainValue(chain, 'delay'), 80);
  chain[1].on = false;
  assert.equal(chainValue(chain, 'delay'), null);
  assert.equal(chainValue(chain, 'reverb'), null);
});

test('legacy channel FX and EQ become devices, FX first, keeping automated effects', () => {
  const eq = { enabled: true, bands: [{ type: 'peaking', frequency: 1000, gain: 3, q: 1 }] };
  const chain = legacyChain({ reverb: 40, reverbSize: 70, delay: 0, saturation: 10 }, eq, ['delay']);
  assert.deepEqual(chain.map(device => device.type), ['reverb', 'delay', 'saturation', 'eq']);
  assert.equal(chain[0].params.mix, 40);
  assert.equal(chain[0].params.reverbSize, 70);
  assert.equal(chain[1].params.mix, 0);
  assert.equal(legacyChain({ reverb: 40, bypassed: true }, null).length, 0);
  assert.ok(chainActive(chain));
  assert.ok(!chainActive([createDevice('reverb', { mix: 0 }), { ...createDevice('eq'), on: true }]));
  assert.ok(!chainActive([{ ...createDevice('compressor'), on: false }]));
});
