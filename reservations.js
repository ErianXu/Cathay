'use strict';

(function () {
  const { createReservationClient, slotState } = window.ReservationClient;
  const $ = selector => document.querySelector(selector);
  const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const loungeNames = { 1: '寰宇堂頭等', 2: '玉衡堂頭等', 3: '寰宇堂商務', 4: '玉衡堂商務', 5: '玲瓏堂' };
  const userNames = { 1: '旅客甲', 2: '旅客乙', 3: '旅客丙', 4: '普通會員' };
  const tiers = { first: '頭等艙', business: '商務艙', diamond: '鑽石會員', gold: '金卡會員', standard: '普通會員' };
  const modeLabels = { required: '需預約', optional: '可預約或現場使用', walk_in: '無需預約' };
  const serviceNames = { shower: '淋浴', dining: '用餐', massage: '按摩', rest: '休息／日間套房', work: '工作空間' };
  const confirmationCopy = {
    book: ['確認預約', '確認預約', '確認後會佔用這個時段的名額。'],
    join: ['加入候補', '加入候補', '候補不等於已確認預約。有空位時會按次序發出限時邀請。'],
    cancel: ['取消預約', '取消預約', '取消後名額會釋出；若有候補旅客，系統會向下一位發出邀請。'],
    leave: ['退出候補', '退出候補', '您將退出此時段的候補；如已有邀請，保留的名額也會釋出。'],
    accept: ['確認候補時段', '接受並確認', '接受後才會建立已確認預約。邀請過期或名額狀態改變時，系統會重新檢查。']
  };
  const savedUser = Number(readSession('reservation-demo-user'));
  let userId = [1, 2, 3, 4].includes(savedUser) ? savedUser : 1;
  let client = createReservationClient({ userId });
  let context;
  let data;
  let date;
  let loungeId = 1;
  let tab = 'services';
  let busy = false;
  let fresh = false;
  let pendingOperation;
  let pollTimer;
  let countdownTimer;
  const memoryKeys = new Map();

  function readSession(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
  function writeSession(key, value) { try { sessionStorage.setItem(key, value); } catch {} }
  function pendingKey(slotId) {
    const name = 'reservation-request-' + userId + '-' + slotId;
    let key = readSession(name) || memoryKeys.get(name);
    if (!key) { key = 'ui-' + crypto.randomUUID(); memoryKeys.set(name, key); writeSession(name, key); }
    return key;
  }
  function forgetKey(slotId) {
    const name = 'reservation-request-' + userId + '-' + slotId;
    memoryKeys.delete(name);
    try { sessionStorage.removeItem(name); } catch {}
  }
  function message(selector, text) {
    $(selector).textContent = text || '';
    $(selector).hidden = !text;
  }
  function controls() {
    $('#demoUser').disabled = busy || !context;
    $('#lounge').disabled = busy || !data;
    $('#serviceDate').disabled = busy || !context;
    $('#refresh').disabled = busy;
    $('#confirmApproval').disabled = busy || !fresh;
    $('#dismissApproval').disabled = busy;
    document.querySelectorAll('[data-action]').forEach(button => { button.disabled = busy || !fresh; });
  }
  function nameOfLounge(id) { return loungeNames[id] || data?.lounges.find(row => row.id === id)?.name || '貴賓室'; }
  function nameOfService(slot) { return serviceNames[slot.service_code] || slot.display_name; }
  function slotById(id) { return data?.allSlots.find(slot => slot.id === id); }
  function button(action, id, label, primary = false) {
    return '<button type="button" class="' + (primary ? 'primary' : 'secondary') + '" data-action="' + action + '" data-id="' + id + '">' + escape(label) + '</button>';
  }
  function slotRows(service) {
    const slots = data.slots.filter(slot => slot.lounge_id === loungeId && slot.service_code === service.service_code);
    if (!slots.length) return '<p class="description">此日期暫無可預約時段。</p>';
    return slots.map(slot => {
      const state = slotState(slot, data.reservations, data.waitlist);
      let action;
      if (!service.eligible) action = '<span class="state-label">資格不適用</span>';
      else if (state.kind === 'available') action = button('book', slot.id, '預約', true);
      else if (state.kind === 'full') action = button('join', slot.id, '加入候補');
      else if (state.kind === 'confirmed') action = button('view-reservations', slot.id, '查看');
      else action = button('view-waitlist', slot.id, state.kind === 'offered' ? '確認邀請' : '查看');
      return '<div class="slot-row" data-slot-id="' + slot.id + '"><div class="slot-main"><strong class="slot-time">' + escape(slot.start_time + ' – ' + slot.end_time) + '</strong><span class="slot-state ' + state.kind + '">' + escape(state.label) + '</span></div>' + action + '</div>';
    }).join('');
  }
  function renderServices() {
    if (!data.services.length) return '<p class="empty">這間貴賓室暫無演示服務。<small>請選擇其他貴賓室。</small></p>';
    return data.services.map(service => {
      let body;
      if (service.reservation_mode === 'walk_in') body = '<p class="description">' + (service.eligible ? '可自行安排使用；加入行程不會建立預約或佔用庫存。' : '此演示旅客的資格不適用於這項服務。') + '</p>' + (service.eligible ? '<a class="walk-in-link" href="./">返回行程安排</a>' : '');
      else body = (!service.eligible ? '<p class="description">此演示旅客的資格不適用於這項服務。</p>' : '') + slotRows(service);
      return '<section class="service-group"><div class="service-heading"><h2>' + escape(serviceNames[service.service_code] || service.display_name) + '</h2><span class="mode">' + escape(modeLabels[service.reservation_mode]) + '</span></div>' + body + '</section>';
    }).join('');
  }
  function recordDetails(slot) {
    return '<p class="record-time">' + escape(slot.service_date + ' · ' + slot.start_time + ' – ' + slot.end_time) + '</p><p class="record-place">' + escape(nameOfLounge(slot.lounge_id)) + ' · 香港時間</p>';
  }
  function reservationRecord(row) {
    const slot = slotById(row.service_slot_id);
    if (!slot) return '';
    const labels = { confirmed: '已確認', cancelled: '已取消', completed: '已完成', no_show: '未出席' };
    return '<article class="record" data-reservation-id="' + row.id + '"><div class="record-top"><h2 class="record-heading">' + escape(nameOfService(slot)) + '</h2><span class="badge ' + (row.status === 'confirmed' ? '' : 'neutral') + '">' + escape(labels[row.status] || row.status) + '</span></div>' + recordDetails(slot) + (row.status === 'confirmed' ? '<div class="record-actions">' + button('cancel', row.id, '取消預約') + '</div>' : '') + '</article>';
  }
  function renderReservations() {
    const current = data.reservations.filter(row => row.status === 'confirmed');
    const history = data.reservations.filter(row => row.status !== 'confirmed');
    return (current.length ? current.map(reservationRecord).join('') : '<p class="empty">目前沒有已確認預約。<small>在「服務」選擇可用時段，確認後會顯示於此。</small></p>') + (history.length ? '<h2 class="history-title">歷史記錄</h2>' + history.map(reservationRecord).join('') : '');
  }
  function waitlistRecord(row) {
    const slot = slotById(row.service_slot_id);
    if (!slot) return '';
    const offered = row.status === 'offered';
    const labels = { waiting: '候補第 ' + row.position + ' 位', offered: '待確認邀請', accepted: '已接受', expired: '邀請已過期', cancelled: '已退出' };
    const active = ['waiting', 'offered'].includes(row.status);
    return '<article class="' + (offered ? 'invitation' : 'record') + '" data-entry-id="' + row.id + '"><div class="record-top"><h2 class="record-heading">' + escape(offered ? '空位已釋出 · ' + nameOfService(slot) : nameOfService(slot)) + '</h2><span class="badge ' + (active ? 'wait' : 'neutral') + '">' + escape(labels[row.status] || row.status) + '</span></div>' + recordDetails(slot) + (offered ? '<p class="expiry" data-expires="' + escape(row.offer_expires_at) + '"></p>' : '') + (active ? '<div class="record-actions">' + (offered ? button('accept', row.id, '接受並確認', true) : '') + button('leave', row.id, offered ? '放棄邀請' : '退出候補') + '</div>' : '') + '</article>';
  }
  function renderWaitlist() {
    const active = data.waitlist.filter(row => ['waiting', 'offered'].includes(row.status));
    const history = data.waitlist.filter(row => !['waiting', 'offered'].includes(row.status));
    return (active.length ? active.map(waitlistRecord).join('') : '<p class="empty">目前沒有候補中的服務。<small>時段已滿時可加入候補。有空位後會在這裡收到限時邀請。</small></p>') + (history.length ? '<h2 class="history-title">候補歷史</h2>' + history.map(waitlistRecord).join('') : '');
  }
  function render() {
    document.querySelectorAll('[data-tab]').forEach(button => {
      if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    $('#filters').hidden = tab !== 'services';
    $('#reservationCount').textContent = data ? data.reservations.filter(row => row.status === 'confirmed').length : 0;
    $('#waitlistCount').textContent = data ? data.waitlist.filter(row => ['waiting', 'offered'].includes(row.status)).length : 0;
    $('#content').innerHTML = !data ? '<p class="empty">' + (context ? '請刷新以讀取此旅客的記錄。' : '正在讀取空位與預約…') + '</p>' : tab === 'services' ? renderServices() : tab === 'reservations' ? renderReservations() : renderWaitlist();
    updateCountdowns(); controls();
  }
  function updateCountdowns() {
    document.querySelectorAll('[data-expires]').forEach(node => {
      const remaining = Math.max(0, Math.ceil((Date.parse(node.dataset.expires) - Date.now()) / 1000));
      const deadline = new Intl.DateTimeFormat('zh-HK', { timeZone: 'Asia/Hong_Kong', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(node.dataset.expires));
      node.textContent = remaining > 0 ? '名額保留至 ' + deadline + '，剩餘 ' + Math.floor(remaining / 60) + ' 分 ' + remaining % 60 + ' 秒。' : '邀請期限已到，正在等候刷新。';
    });
  }
  async function refresh({ quiet = false } = {}) {
    if (busy || (quiet && $('#approval').open)) return false;
    busy = true; controls(); $('#content').setAttribute('aria-busy', 'true');
    try {
      if (!context) {
        context = await client.getContext();
        if (!context.users.length || !context.dates.length) throw new Error('資料庫沒有完整的演示資料，請使用新的 RESERVATION_DB_PATH 啟動。');
        if (!context.users.some(user => user.id === userId)) { userId = context.users[0].id; client = createReservationClient({ userId }); }
        date = context.dates[0];
        $('#demoUser').innerHTML = context.users.map(user => '<option value="' + user.id + '">' + escape((userNames[user.id] || user.display_name) + ' · ' + (tiers[user.membership_tier] || user.membership_tier)) + '</option>').join('');
        $('#demoUser').value = String(userId);
        $('#serviceDate').innerHTML = context.dates.map(value => '<option>' + escape(value) + '</option>').join('');
      }
      const next = await client.load({ date, loungeId });
      const changed = JSON.stringify(next) !== JSON.stringify(data);
      data = next; fresh = true;
      data.reservations.filter(row => row.status === 'confirmed').forEach(row => forgetKey(row.service_slot_id));
      const options = data.lounges.map(row => '<option value="' + row.id + '">' + escape(nameOfLounge(row.id)) + '</option>').join('');
      if ($('#lounge').innerHTML !== options) $('#lounge').innerHTML = options;
      $('#lounge').value = String(loungeId);
      message('#error', '');
      $('#updatedAt').textContent = '已同步本機資料庫 · ' + new Intl.DateTimeFormat('zh-HK', { timeZone: 'Asia/Hong_Kong', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()) + ' · 每 5 秒刷新';
      if (changed || !quiet) render();
      return true;
    } catch (error) {
      fresh = false;
      message('#error', error.message);
      if (!data) $('#content').innerHTML = '<p class="empty">尚未讀取到預約資料。<small>請在終端執行 npm start，再開啟 http://127.0.0.1:8765/reservations.html。</small></p>';
      return false;
    } finally { busy = false; $('#content').setAttribute('aria-busy', 'false'); controls(); }
  }
  function propose(action, id) {
    if (!fresh || busy) return;
    const row = ['cancel'].includes(action) ? data.reservations.find(value => value.id === id) : ['accept', 'leave'].includes(action) ? data.waitlist.find(value => value.id === id) : null;
    const slot = slotById(row ? row.service_slot_id : id);
    if (!slot || !confirmationCopy[action]) return;
    const [title, label, note] = confirmationCopy[action];
    pendingOperation = { action, id, slot, userId };
    $('#approvalTitle').textContent = title;
    $('#confirmApproval').textContent = label;
    $('#approvalDetail').textContent = (userNames[userId] || '演示旅客') + ' · ' + nameOfService(slot) + '\n' + slot.service_date + ' · ' + slot.start_time + ' – ' + slot.end_time + '\n' + nameOfLounge(slot.lounge_id) + ' · 香港時間';
    $('#approvalNote').textContent = note;
    $('#approval').showModal();
  }
  async function approve() {
    if (busy || !fresh || !pendingOperation || pendingOperation.userId !== userId) return;
    const operation = pendingOperation;
    busy = true; controls(); $('#confirmApproval').textContent = '正在提交…';
    let failure;
    try {
      if (operation.action === 'book') await client.book(operation.id, pendingKey(operation.id));
      else await client[operation.action](operation.id);
      if (operation.action === 'book') forgetKey(operation.id);
    } catch (error) {
      failure = error;
      if (operation.action === 'book' && error.status && error.status < 500) forgetKey(operation.id);
    }
    $('#approval').close(); pendingOperation = null; busy = false;
    if (!failure) tab = ['book', 'cancel', 'accept'].includes(operation.action) ? 'reservations' : 'waitlist';
    const synced = await refresh();
    if (failure) { message('#notice', ''); message('#error', failure.message); }
    else message('#notice', { book: '預約已確認，記錄已寫入本機資料庫。', cancel: '預約已取消。有候補旅客時，系統已向下一位發出邀請。', join: '已加入候補，空位釋出後請在此頁確認邀請。', leave: '已退出候補。', accept: '已接受邀請，預約現已確認。' }[operation.action] + (synced ? '' : ' 請刷新以讀取最新記錄。'));
    document.querySelector('[data-tab="' + tab + '"]').focus();
  }
  $('#content').addEventListener('click', event => {
    const target = event.target.closest('[data-action]');
    if (!target || target.disabled) return;
    if (target.dataset.action.startsWith('view-')) { tab = target.dataset.action === 'view-reservations' ? 'reservations' : 'waitlist'; render(); return; }
    propose(target.dataset.action, Number(target.dataset.id));
  });
  document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => { tab = button.dataset.tab; render(); }));
  $('#demoUser').addEventListener('change', async event => {
    userId = Number(event.target.value); writeSession('reservation-demo-user', String(userId)); client = createReservationClient({ userId });
    data = null; fresh = false; message('#notice', ''); message('#error', ''); render(); await refresh();
  });
  $('#lounge').addEventListener('change', async event => { loungeId = Number(event.target.value); data = null; fresh = false; render(); await refresh(); });
  $('#serviceDate').addEventListener('change', async event => { date = event.target.value; data = null; fresh = false; render(); await refresh(); });
  $('#refresh').addEventListener('click', () => refresh());
  $('#confirmApproval').addEventListener('click', approve);
  $('#approval').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('#approval').addEventListener('close', () => { if (!busy) pendingOperation = null; });
  function startPolling() {
    clearInterval(pollTimer); clearInterval(countdownTimer);
    pollTimer = setInterval(() => { if (!document.hidden) refresh({ quiet: true }); }, 5000);
    countdownTimer = setInterval(() => { if (!document.hidden) updateCountdowns(); }, 1000);
  }
  window.addEventListener('pagehide', () => { clearInterval(pollTimer); clearInterval(countdownTimer); });
  window.addEventListener('pageshow', () => { startPolling(); refresh({ quiet: true }); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh({ quiet: true }); });
  startPolling(); refresh();
})();
