const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { startAppServer } = require('../server');
const { createReservationRuntime } = require('../backend/reservation-runtime');
const { createReservationClient, slotState } = require('../reservation-client');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reservation-app-'));
  const filename = path.join(directory, 'demo.sqlite');
  let running = await startAppServer({ filename, port: 0, apiKey: '' });
  t.after(async () => { await running.close(); await fs.rm(directory, { recursive: true, force: true }); });
  return {
    get running() { return running; },
    get origin() { return 'http://127.0.0.1:' + running.address.port; },
    client(userId) {
      return createReservationClient({ userId, fetchImpl: (route, options) => {
        const origin = 'http://127.0.0.1:' + running.address.port;
        return fetch(new URL(route, origin + '/'), { ...options, headers: { ...options.headers, Origin: origin } });
      } });
    },
    async restart() { await running.close(); running = await startAppServer({ filename, port: 0, apiKey: '' }); }
  };
}

test('main server serves the reservation page and API on the same origin without changing chat status', async t => {
  const app = await fixture(t);
  for (const resource of ['reservations.html', 'reservations.css', 'reservation-client.js', 'reservations.js']) {
    const response = await fetch(app.origin + '/' + resource);
    assert.equal(response.status, 200, resource);
    assert.ok((await response.text()).length > 0);
  }
  const status = await fetch(app.origin + '/api/status').then(response => response.json());
  assert.equal(status.mode, 'demo');
  const context = await app.client(1).getContext();
  assert.equal(context.mock, true);
  assert.equal(context.timezone, 'Asia/Hong_Kong');
  assert.deepEqual(context.dates, ['2026-11-01']);
  assert.deepEqual(context.users.map(user => user.id), [1, 2, 3, 4]);
  const blocked = await fetch(app.origin + '/api/reservation-demo', { headers: { Origin: 'https://example.com' } });
  assert.equal(blocked.status, 403);
});

test('browser client completes the last massage slot, waitlist, hold and acceptance flow with persistence', async t => {
  const app = await fixture(t);
  const a = app.client(1), b = app.client(2);
  const filters = { date: '2026-11-01', loungeId: 1 };
  const first = await a.load(filters);
  const slot = first.slots.find(slot => slot.id === 1001);
  assert.equal(slotState(slot, first.reservations, first.waitlist).kind, 'available');
  const booking = await a.book(1001, 'ui-flow-a');
  assert.equal((await a.book(1001, 'ui-flow-a')).id, booking.id);
  await assert.rejects(b.book(1001, 'ui-flow-b'), error => error.code === 'SLOT_FULL');
  const entry = await b.join(1001);
  const waiting = await b.load(filters);
  assert.equal(slotState(waiting.slots.find(slot => slot.id === 1001), waiting.reservations, waiting.waitlist).kind, 'waiting');
  assert.equal(waiting.waitlist.find(row => row.id === entry.id).position, 1);
  await assert.rejects(b.cancel(booking.id), error => error.code === 'FORBIDDEN');
  await a.cancel(booking.id);
  const offered = await b.load(filters);
  const held = offered.slots.find(slot => slot.id === 1001);
  assert.deepEqual([held.occupied, held.held, held.available], [0, 1, 0]);
  assert.equal(slotState(held, offered.reservations, offered.waitlist).kind, 'offered');
  await assert.rejects(a.book(1001, 'ui-hold-steal'), error => error.code === 'SLOT_FULL');
  const accepted = await b.accept(entry.id);
  assert.equal(accepted.status, 'confirmed');
  await app.restart();
  const persisted = await b.load(filters);
  assert.equal(persisted.reservations.find(row => row.id === accepted.id).status, 'confirmed');
  const occupied = persisted.slots.find(slot => slot.id === 1001);
  assert.deepEqual([occupied.occupied, occupied.held, occupied.available], [1, 0, 0]);
  assert.equal(slotState(occupied, persisted.reservations, persisted.waitlist).kind, 'confirmed');
  assert.ok(!persisted.reservations.some(row => row.user_id === 1));
});

test('client shows restricted inventory while catalogue marks eligibility, and loads metadata from other dates', async t => {
  const app = await fixture(t);
  const guest = await app.client(4).load({ date: '2026-11-01', loungeId: 1 });
  assert.ok(guest.slots.some(slot => slot.id === 1001));
  assert.equal(guest.services.find(service => service.service_code === 'massage').eligible, false);
  await assert.rejects(app.client(4).book(1001, 'restricted-ui'), error => error.code === 'NOT_ELIGIBLE');
  const previousDate = await app.client(1).load({ date: '2026-11-02', loungeId: 1 });
  assert.equal(previousDate.slots.length, 0);
  assert.ok(previousDate.allSlots.some(slot => slot.id === 1002));
  const walkIn = await app.client(4).load({ date: '2026-11-01', loungeId: 5 });
  assert.ok(walkIn.services.every(service => service.reservation_mode === 'walk_in'));
});

test('runtime maintenance advances expired offers without requiring a booking request or a mutating GET', () => {
  let now = new Date('2026-10-11T10:00:00.000Z');
  const runtime = createReservationRuntime({ filename: ':memory:', clock: () => now, offerTtlMs: 1000 });
  try {
    const { service, db } = runtime;
    const reservation = service.createReservation(1, 1001, 'expiry-ui-a');
    const first = service.joinWaitlist(2, 1001);
    // Passenger A can rejoin after cancelling, behind Passenger B.
    service.cancelReservation(reservation.id, 1);
    const next = service.joinWaitlist(1, 1001);
    now = new Date(now.getTime() + 1000);
    const before = db.prepare('SELECT count(*) AS n FROM reservation_events').get().n;
    assert.equal(service.getUserWaitlist(2).find(row => row.id === first.id).status, 'expired');
    assert.equal(db.prepare('SELECT count(*) AS n FROM reservation_events').get().n, before);
    runtime.maintain();
    assert.equal(service.getUserWaitlist(1).find(row => row.id === next.id).status, 'offered');
    assert.equal(db.prepare('SELECT status FROM waitlist_entries WHERE id = ?').get(first.id).status, 'expired');
  } finally { runtime.close(); runtime.close(); }
});

test('client reports timeouts, invalid responses and domain errors without fabricating success', async () => {
  const timeout = createReservationClient({ fetchImpl: async () => { throw new DOMException('Timed out', 'TimeoutError'); } });
  await assert.rejects(timeout.book(1001, 'retry-key'), error => error.code === 'NETWORK_ERROR');
  const malformed = createReservationClient({ fetchImpl: async () => ({ ok: true, json: async () => ({ slots: [] }) }) });
  await assert.rejects(malformed.getContext(), error => error.code === 'INVALID_RESPONSE');
  const full = createReservationClient({ fetchImpl: async () => ({ ok: false, status: 409, json: async () => ({ error: { code: 'SLOT_FULL' } }) }) });
  await assert.rejects(full.book(1001, 'retry-key'), error => error.code === 'SLOT_FULL' && /候補/.test(error.message));
});

test('client binds mutations to the selected demo identity and preserves the supplied retry key', async () => {
  const calls = [];
  const client = createReservationClient({ userId: 2, fetchImpl: async (url, options) => {
    calls.push({ url, options }); return { ok: true, json: async () => ({ data: { id: 8, status: 'confirmed' } }) };
  } });
  await client.book(1001, 'unchanged-retry-key');
  await client.book(1001, 'unchanged-retry-key');
  assert.deepEqual(calls.map(call => JSON.parse(call.options.body)), [{ slotId: 1001, idempotencyKey: 'unchanged-retry-key' }, { slotId: 1001, idempotencyKey: 'unchanged-retry-key' }]);
  assert.ok(calls.every(call => call.options.headers['X-Demo-User-Id'] === '2'));
  assert.equal(slotState({ id: 1001, direct_bookable: true, available: 1 }, [{ service_slot_id: 1001, status: 'cancelled' }], [{ service_slot_id: 1001, status: 'expired' }]).kind, 'available');
});
