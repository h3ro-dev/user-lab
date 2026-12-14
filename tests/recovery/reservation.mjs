import {once} from 'node:events';
import {createServer} from 'node:http';

export const scenarios = Object.freeze({
  correct: 'One saved Friday reservation retains its note after retry and reload',
  stale_thursday_only: 'An old confirmation can hide a failed Friday submission',
  duplicate_write_on_retry: 'One visible Friday row can hide two writes',
  mobile_occluded_retry: 'A promotion can cover the visible Retry button on a phone',
  mobile_offscreen_retry: 'Retry can be below the fold when the notice appears on a phone',
  lost_note_after_reload: 'A correct note on screen can mask the wrong saved note',
  wrong_day_on_commit: 'A confirmation can belong to the wrong reservation day',
  lost_pending_on_reload: 'Reloading before Retry can erase the recovery notice',
});

const days = ['Wednesday','Thursday','Friday','Saturday'];

function html(mode) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbor Library reservations</title>
<style>
  :root{color-scheme:light;color:#18362f;background:#edf4ef;font:1rem/1.45 system-ui,sans-serif}
  *{box-sizing:border-box}
  body{max-width:39rem;margin:auto;padding:1rem}
  [hidden]{display:none!important}
  h1{margin:0 0 1rem;font-size:clamp(1.6rem,5vw,2.4rem);line-height:1.1;letter-spacing:-.04em}
  h2{font-size:1.06rem;margin:0 0 .5rem}
  section,[role=alert]{background:#fff;border:1px solid #c8dbce;border-radius:.75rem;padding:.85rem;margin:0 0 .8rem}
  label{display:block;margin:.62rem 0 .26rem;font-weight:680}
  input,select,button{font:inherit}
  input,select{display:block;width:100%;padding:.55rem .7rem;border:1px solid #829e8f;border-radius:.46rem;background:#f7fbf8;color:inherit}
  button{min-height:44px;margin:.65rem 0 0;padding:.54rem .9rem;border:1px solid #205640;border-radius:.46rem;color:white;background:#205640;cursor:pointer}
  :focus-visible{outline:3px solid #356bed;outline-offset:2px}
  [role=alert]{background:#fff0d2;border-color:#ac6e17;color:#5b3908}
  [role=alert] p{margin:.42rem 0 0}
  [role=alert] button{background:#85490a;border-color:#85490a}
  .reservation{display:flex;justify-content:space-between;align-items:center;gap:.6rem;padding:.42rem 0;border-top:1px solid #dce8e0}
  .reservation span{margin-inline:.12rem}
  .badge{font-size:.78rem;padding:.22rem .45rem;border-radius:1rem;color:#1c4d32;background:#e2f2e5;font-weight:650}
  #promotion{display:none}
  @media (max-width:480px){
    [data-mode=mobile_occluded_retry] [role=alert]{position:fixed;inset:auto 0 0;margin:0;z-index:1}
    [data-mode=mobile_occluded_retry] #promotion{display:grid;place-items:center;position:fixed;inset:auto 0 0;height:100px;
      background:#182d25;color:white;z-index:2;font-weight:680;pointer-events:auto}
    [data-mode=mobile_offscreen_retry] [role=alert]{position:relative}
    [data-mode=mobile_offscreen_retry] #retry{position:absolute;top:calc(100vh + 3rem);left:.85rem}
  }
</style>
</head>
<body data-mode="${mode}" data-ready="false">
<main>
  <h1>Harbor Library reservations</h1>
  <section aria-labelledby="reservations-title">
    <h2 id="reservations-title">Your reservations</h2>
    <div id="reservation-list"></div>
  </section>
  <div role="alert" hidden>
    <strong id="recovery-title"></strong>
    <p id="recovery-detail"></p>
    <button id="retry" type="button">Retry / Check status</button>
  </div>
  <section aria-labelledby="new-title">
    <h2 id="new-title">New reservation</h2>
    <form id="reserve" data-submit-state="idle">
      <label for="day">Day</label>
      <select id="day" name="day">${days.map(day => '<option>'+day+'</option>').join('')}</select>
      <label for="note">Arrival note</label>
      <input id="note" name="note" autocomplete="off">
      <button id="submit" type="submit">Submit reservation</button>
    </form>
  </section>
</main>
<div id="promotion" aria-label="Promotion">Library events this week</div>
<script>
  const mode = document.body.dataset.mode;
  const pendingKey = 'demo-reservation-pending';
  const sequenceKey = 'demo-reservation-sequence';
  const form = document.querySelector('#reserve');
  const retry = document.querySelector('#retry');
  const alert = document.querySelector('[role=alert]');
  const promotion = document.querySelector('#promotion');
  const noteInput = document.querySelector('#note');
  const dayInput = document.querySelector('#day');

  function pendingAttempt() {
    return JSON.parse(localStorage.getItem(pendingKey) || 'null');
  }

  function newKey() {
    const sequence = Number(localStorage.getItem(sequenceKey) || 0) + 1;
    localStorage.setItem(sequenceKey,String(sequence));
    return 'reservation-' + sequence;
  }

  function showRecovery(pending) {
    alert.hidden = !pending;
    promotion.hidden = !pending;
    if (!pending) return;
    document.querySelector('#recovery-title').textContent = 'Connection lost while confirming your ' + pending.day + ' reservation';
    document.querySelector('#recovery-detail').textContent = 'Your note (' + pending.note + ') may already be saved. Retry to check the reservation.';
  }

  function renderReservations(reservations) {
    const list = document.querySelector('#reservation-list');
    const visible = mode === 'duplicate_write_on_retry'
      ? [...new Map(reservations.map(item => [item.day,item])).values()]
      : reservations;
    list.replaceChildren(...visible.map(item => {
      const row = document.createElement('article');
      row.className = 'reservation';
      row.dataset.testid = 'reservation-' + item.day;
      row.dataset.recordId = item.id;
      const details = document.createElement('div');
      const day = document.createElement('strong');
      day.dataset.testid = 'day';
      day.textContent = item.day;
      const note = document.createElement('span');
      note.dataset.testid = 'note';
      note.textContent = item.note;
      details.append(day,document.createTextNode(' · '),note);
      const status = document.createElement('span');
      status.className = 'badge';
      status.dataset.testid = 'confirmation';
      status.textContent = item.status;
      row.append(details,status);
      return row;
    }));
  }

  async function loadReservations(optimistic) {
    const response = await fetch('/api/reservations',{cache:'no-store'});
    const {reservations} = await response.json();
    if (mode === 'lost_note_after_reload' && optimistic) {
      renderReservations(reservations.map(item => item.day === optimistic.day ? {...item,note:optimistic.note} : item));
    } else {
      renderReservations(reservations);
    }
  }

  async function submit(pending) {
    form.dataset.submitState = 'sending';
    retry.disabled = true;
    try {
      const response = await fetch('/api/reservations',{
        method:'POST',
        headers:{'Content-Type':'application/json','Idempotency-Key':pending.key},
        body:JSON.stringify({day:pending.day,note:pending.note}),
      });
      if (!response.ok) throw Error('Reservation could not be confirmed.');
      await loadReservations(pending);
      localStorage.removeItem(pendingKey);
      showRecovery(null);
      form.dataset.submitState = 'saved';
    } catch {
      if (mode === 'stale_thursday_only') {
        localStorage.removeItem(pendingKey);
        showRecovery(null);
      } else {
        showRecovery(pending);
      }
      form.dataset.submitState = 'interrupted';
    } finally {
      retry.disabled = false;
    }
  }

  form.addEventListener('submit',event => {
    event.preventDefault();
    const day = dayInput.value;
    const note = noteInput.value;
    const existing = pendingAttempt();
    const pending = existing?.day === day && existing.note === note ? existing : {day,note,key:newKey()};
    localStorage.setItem(pendingKey,JSON.stringify(pending));
    void submit(pending);
  });
  retry.addEventListener('click',() => {
    const pending = pendingAttempt();
    if (pending) void submit(pending);
  });

  (async () => {
    await loadReservations();
    if (mode === 'lost_pending_on_reload') localStorage.removeItem(pendingKey);
    showRecovery(pendingAttempt());
    document.body.dataset.ready = 'true';
  })();
</script>
</body>
</html>`;
}

function send(res,status,body,type='application/json') {
  res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store'});
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function payload(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) return null;
  }
  try { return JSON.parse(body); }
  catch { return null; }
}

// The fixture commits in memory and returns a normal HTTP response. Playwright
// withholds that response from the browser after the first attempted submit.
export async function startReservationFixture(mode='correct') {
  if (typeof mode !== 'string' || !Object.hasOwn(scenarios,mode)) {
    throw Error('Choose a known reservation fixture mode.');
  }
  const reservations = [{id:'existing-thursday',day:'Thursday',note:'window seat',status:'Confirmed'}];
  const storedByKey = new Map();
  const ledger = {attempts:0,writes:0,deduplicated:0};
  const server = createServer(async (req,res) => {
    if (req.method === 'GET' && req.url === '/') return send(res,200,html(mode),'text/html; charset=utf-8');
    if (req.url !== '/api/reservations') return send(res,404,{error:'Not found'});
    if (req.method === 'GET') return send(res,200,{reservations});
    if (req.method !== 'POST') return send(res,405,{error:'Expected GET or POST'});
    try {
      const data = await payload(req);
      const key = req.headers['idempotency-key'];
      if (!data || !days.includes(data.day) || typeof data.note !== 'string' || typeof key !== 'string' || !key) {
        return send(res,400,{error:'A day, note, and request key are required'});
      }
      ledger.attempts++;
      if (mode === 'stale_thursday_only') return send(res,503,{error:'Reservation service unavailable'});
      const existing = storedByKey.get(key);
      if (existing && mode !== 'duplicate_write_on_retry') {
        ledger.deduplicated++;
        return send(res,200,{reservation:existing});
      }
      const reservation = {
        id:'reservation-' + ++ledger.writes,
        day:mode === 'wrong_day_on_commit' ? 'Saturday' : data.day,
        note:mode === 'lost_note_after_reload' ? 'side gate' : data.note,
        status:'Confirmed',
      };
      reservations.push(reservation);
      storedByKey.set(key,reservation);
      send(res,200,{reservation});
    } catch {
      send(res,400,{error:'Could not read the reservation'});
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {
    base:'http://127.0.0.1:' + server.address().port,
    observe:() => structuredClone({...ledger,reservations}),
    close:async () => {
      const closed = once(server,'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
