(function (root, factory) {
  const exports = factory();
  if (typeof module === 'object' && module.exports) module.exports = exports;
  else root.ReservationClient = exports;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ERROR_MESSAGES = {
    SLOT_FULL: '時段已滿，您可以加入候補。',
    SLOT_AVAILABLE: '已有可預約空位，請刷新後直接預約。',
    NOT_ELIGIBLE: '此演示旅客的會員資格不適用於這項服務。',
    ALREADY_RESERVED: '您已預約這個時段，請查看「我的預約」。',
    WAITLIST_OFFER_PENDING: '您已有候補邀請，請在「候補」確認此時段。',
    OFFER_EXPIRED: '邀請已過期，請刷新空位後重新預約或候補。',
    OFFER_NOT_AVAILABLE: '此候補目前沒有可接受的邀請，請刷新後再操作。',
    INVALID_WAITLIST_STATE: '候補狀態已改變，請刷新後再操作。',
    INVALID_RESERVATION_STATE: '預約狀態已改變，請刷新後再操作。',
    FORBIDDEN: '只能管理目前演示旅客自己的記錄。',
    DATABASE_BUSY: '資料庫正在處理另一項操作，請稍後重試。',
    WALK_IN_SERVICE: '此服務無需預約，可直接加入行程。',
    INVALID_INPUT: '提交內容無效，請刷新後再試。'
  };

  function createReservationClient({ userId = 1, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
    if (!Number.isSafeInteger(userId) || userId < 1) throw new TypeError('userId must be a positive integer.');
    async function request(path, { method = 'GET', body, anonymous = false } = {}) {
      try {
        const response = await fetchImpl(path, {
          method, cache: 'no-store',
          headers: { ...(anonymous ? {} : { 'X-Demo-User-Id': String(userId) }), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeoutMs)
        });
        let payload;
        try { payload = await response.json(); } catch { throw Object.assign(new Error('伺服器回應無法讀取，請確認使用 npm start 啟動。'), { code: 'INVALID_RESPONSE' }); }
        if (!response.ok) {
          const code = payload.error?.code || 'API_UNAVAILABLE';
          throw Object.assign(new Error(ERROR_MESSAGES[code] || '此操作未完成，請刷新資料後重試。'), { code, status: response.status });
        }
        if (!Object.hasOwn(payload, 'data')) throw Object.assign(new Error('預約 API 尚未接入，請重啟最新版的本機伺服器。'), { code: 'INVALID_RESPONSE' });
        return payload.data;
      } catch (error) {
        if (typeof error.code === 'string') throw error;
        throw Object.assign(new Error('無法連接本機預約服務。請保持 npm start 運行，再按「刷新」。'), { code: 'NETWORK_ERROR', cause: error });
      }
    }
    return {
      getContext: () => request('./api/reservation-demo'),
      async load({ date, loungeId }) {
        const [lounges, services, slots, reservations, waitlist] = await Promise.all([
          request('./api/lounges'),
          request('./api/lounges/' + loungeId + '/services'),
          // Show unavailable and restricted inventory too; service.eligible controls
          // the UI, and the server independently enforces membership on mutations.
          request('./api/services/slots?date=' + encodeURIComponent(date) + '&includeFull=true', { anonymous: true }),
          request('./api/users/' + userId + '/reservations'),
          request('./api/users/' + userId + '/waitlist')
        ]);
        const known = new Set(slots.map(slot => slot.id));
        const missing = [...new Set([...reservations, ...waitlist].map(row => row.service_slot_id).filter(id => !known.has(id)))];
        const extras = await Promise.all(missing.map(id => request('./api/slots/' + id + '/availability')));
        return { lounges, services, slots, allSlots: [...slots, ...extras], reservations, waitlist };
      },
      book: (slotId, idempotencyKey) => request('./api/reservations', { method: 'POST', body: { slotId, idempotencyKey } }),
      cancel: id => request('./api/reservations/' + id, { method: 'DELETE' }),
      join: slotId => request('./api/waitlist', { method: 'POST', body: { slotId } }),
      leave: id => request('./api/waitlist/' + id, { method: 'DELETE' }),
      accept: id => request('./api/waitlist/' + id + '/accept', { method: 'POST', body: {} })
    };
  }

  function slotState(slot, reservations, waitlist) {
    const reservation = reservations.find(row => row.service_slot_id === slot.id && row.status === 'confirmed');
    if (reservation) return { kind: 'confirmed', label: '已確認', reservation };
    const entry = waitlist.find(row => row.service_slot_id === slot.id && ['waiting', 'offered'].includes(row.status));
    if (entry) return entry.status === 'offered'
      ? { kind: 'offered', label: '待確認邀請', entry }
      : { kind: 'waiting', label: '候補第 ' + entry.position + ' 位', entry };
    return slot.direct_bookable ? { kind: 'available', label: '剩餘 ' + slot.available + ' 個名額' }
      : { kind: 'full', label: slot.held > 0 ? '名額為候補旅客保留中' : '時段已滿' };
  }

  return { createReservationClient, slotState };
});
