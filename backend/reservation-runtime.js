'use strict';

const { openDatabase, DEFAULT_DATABASE_PATH } = require('./db');
const { createReservationService } = require('./reservation-service');
const { seedDatabase, DEMO_USERS } = require('../database/seed');

// Lifecycle owned by the local app server; importing server.js never opens a file.
function createReservationRuntime({ filename = DEFAULT_DATABASE_PATH, clock = () => new Date(), offerTtlMs = 300000 } = {}) {
  const db = openDatabase({ filename });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    const empty = tables.every(({ name }) => db.prepare(`SELECT count(*) AS n FROM "${name.replaceAll('"', '""')}"`).get().n === 0);
    if (empty) seedDatabase(db);
    const service = createReservationService({ db, clock, offerTtlMs });
    function getDemoContext() {
      const ids = Object.values(DEMO_USERS);
      const users = db.prepare(`SELECT id, display_name, membership_tier FROM users WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids);
      const dates = db.prepare('SELECT DISTINCT service_date FROM service_slots ORDER BY service_date').all().map(row => row.service_date);
      return { mock: true, timezone: 'Asia/Hong_Kong', users, dates, offer_ttl_seconds: offerTtlMs / 1000 };
    }
    function maintain() {
      // GET requests remain read-only. This explicit maintenance job advances
      // expired offers even when no passenger makes another booking request.
      const now = clock().toISOString();
      const ids = db.prepare("SELECT DISTINCT service_slot_id AS id FROM waitlist_entries WHERE status = 'waiting' OR (status = 'offered' AND offer_expires_at <= ?)").all(now);
      for (const { id } of ids) service.offerAvailableSlot(id);
    }
    let timer;
    let closed = false;
    return {
      db, service, getDemoContext, maintain,
      startMaintenance() {
        if (timer || closed) return;
        maintain();
        timer = setInterval(() => {
          try { maintain(); } catch (error) { console.error('Reservation maintenance failed:', error.code || error.name); }
        }, 5000);
        timer.unref();
      },
      close() { if (closed) return; closed = true; clearInterval(timer); db.close(); }
    };
  } catch (error) { db.close(); throw error; }
}

module.exports = { createReservationRuntime };
