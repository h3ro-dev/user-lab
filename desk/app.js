const byId = id => document.getElementById(id);
const form = byId('run-form');
const app = byId('app');
const suite = byId('suite');
const program = byId('program');
const limit = byId('limit');
const hints = {
  learn:'Discover a path to the mission checks and verify it in a fresh browser session.',
  replay:'Run the saved actions and checks in Playwright without model calls.',
  journeys:'Repeat the steps and assertions in this profile.',
  explore:'Try visible controls and track reached states and skipped paths.',
  simulate:'Generate repeatable paths through the profile’s state model.',
  variants:'Exercise scripted journeys with seeded input variations.',
  readiness:'Measure time to the first usable control.',
  audit:'Check the first screen for WCAG rule violations and visible layout problems.',
};
const budgets = {
  learn:['Actions per mission',6,24], explore:['Paths per viewport',12,128],
  variants:['Runs per viewport',12,128], simulate:['Sessions per viewport',12,128],
  readiness:['Samples per viewport',20,128],
};
let data = {apps:[],saved:[],history:[]};
let currentId;
let budgetSuite;
let timer;

async function request(route, body) {
  const config = body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  const response = await fetch('/api/' + route, config);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed.');
  return result;
}

function showError(id, error) {
  const element = byId(id);
  element.textContent = error?.message || '';
  element.hidden = !error;
}

function renderSelection() {
  const choice = data.apps.find(entry => entry.id === app.value);
  const matches = data.saved.filter(entry => entry.app === app.value);
  for (const option of suite.options) {
    if (option.value === 'replay') option.disabled = !matches.length;
    else option.disabled = choice?.options[option.value] === false;
  }
  if (!suite.value || suite.selectedOptions[0].disabled) {
    suite.value = choice?.options.learn ? 'learn' : choice?.options.journeys ? 'journeys' : 'explore';
  }
  const mode = suite.value;
  const saved = program.value;
  program.replaceChildren(...matches.map(entry => new Option(entry.title,entry.id)));
  if (matches.some(entry => entry.id === saved)) program.value = saved;
  byId('suite-help').textContent = hints[mode];
  byId('saved').hidden = mode !== 'replay';
  byId('providers').hidden = mode !== 'learn';
  const provider = byId('provider');
  const reviewer = byId('reviewer');
  const hosted = mode === 'learn' && (provider.value !== 'offline' || reviewer.value !== 'off');
  byId('consent').hidden = !hosted;
  byId('provider-performance').hidden = !hosted;
  form.elements.providerJobs.disabled = !hosted;
  form.elements.coalesceDecisions.disabled = !hosted;
  const recipients = provider.value === 'consult' ? 'Gemini and Jev, plus OpenAI when they disagree' : provider.selectedOptions[0].textContent;
  const routes = data.routes ?? {};
  const selected = [provider.value,reviewer.value];
  byId('routerChoice').hidden = !selected.includes('openrouter');
  byId('hosted-details').textContent = [
    (selected.includes('gemini') || provider.value === 'consult') && 'Google model '+routes.google+'.',
    selected.includes('openrouter') && 'OpenRouter model '+(byId('routerModel').value || routes.openrouter)+'.',
    routes.openaiRoute === 'openrouter' && (selected.includes('openai') || provider.value === 'consult') && 'Luna uses OpenRouter.',
    routes.openaiRoute === 'openrouter' && reviewer.value === 'openai' && 'Some images may be refused. Use Jev for focused checks.',
    provider.value !== 'offline' && 'Exploration sends mission text, control labels, and pending checks to '+recipients+'.',
    reviewer.value !== 'off' && 'Visual review can send a screenshot to '+reviewer.selectedOptions[0].textContent+'.',
  ].filter(Boolean).join(' ');
  if (!hosted) form.elements.hosted.checked = false;
  form.elements.hosted.required = hosted;
  byId('budget').hidden = !budgets[mode];
  limit.disabled = !budgets[mode];
  if (budgets[mode] && mode !== budgetSuite) {
    const [title,initial,max] = budgets[mode];
    byId('budget').querySelector('span').textContent = title;
    limit.value = initial;
    limit.max = max;
  }
  budgetSuite = mode;
  byId('start').disabled = !choice;
}

function renderHistory() {
  byId('empty').hidden = data.history.length > 0;
  byId('records').replaceChildren(...data.history.map(run => {
    const item = document.createElement('li');
    const primary = document.createElement('div');
    const title = document.createElement('a');
    title.textContent = run.products?.join(' · ') || 'Browser run';
    title.href = '/runs/' + encodeURIComponent(run.id) + '/report.html';
    const meta = document.createElement('small');
    meta.textContent = new Date(run.started).toLocaleString() + ' · ' + run.tests + ' cases';
    const status = document.createElement('span');
    status.className = 'badge';
    status.textContent = run.verdict;
    primary.append(title,meta);
    item.append(primary,status);
    return item;
  }));
}

async function refresh(preferred) {
  data = await request('desk');
  for(const name of ['provider','reviewer']) {
    const option=byId(name).querySelector('option[value="gemini"]');
    option.textContent=data.routes?.google==='gemini-decision-1'?'Gemini Decision 1':'Gemini Decision 2';
  }
  const selected = preferred || app.value || 'example-learning.json';
  app.replaceChildren(...data.apps.map(entry => new Option(entry.name,entry.id)));
  if (data.apps.some(entry => entry.id === selected)) app.value = selected;
  renderSelection();
  renderHistory();
  if (!currentId && data.active.length) {
    currentId = data.active.at(-1).id;
    renderRun(data.active.at(-1));
    schedule();
  }
}

function renderRun(run) {
  const running = run.code === null;
  byId('run-status').textContent = running ? 'Running' : run.code === 0 ? 'Complete' : run.code === 130 ? 'Stopped' : 'Needs attention';
  byId('run-status').dataset.state = running ? 'running' : run.code === 0 ? 'complete' : 'attention';
  byId('run-detail').textContent = run.title + ' · ' + hintsTitle(run.suite) + ' · ' + run.cases + ' completed';
  byId('log').hidden = !run.log;
  if (byId('log').textContent !== run.log) {
    byId('log').textContent = run.log;
    byId('log').scrollTop = byId('log').scrollHeight;
  }
  byId('stop').hidden = !running;
  byId('report-link').hidden = !run.report;
  if (run.report) byId('report-link').href = '/runs/' + encodeURIComponent(run.id) + '/report.html';
}

function hintsTitle(value) {
  return [...suite.options].find(option => option.value === value)?.textContent || value;
}

function schedule() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const observed = currentId;
    try {
      const run = await request('run/' + encodeURIComponent(observed));
      if (observed !== currentId) return;
      renderRun(run);
      if (run.code === null) schedule();
      else await refresh();
    } catch (error) {
      byId('run-detail').textContent = error.message;
    }
  }, 400);
}

form.addEventListener('change',renderSelection);
form.addEventListener('submit', async event => {
  event.preventDefault();
  showError('form-error');
  byId('start').disabled = true;
  try {
    const fields = new FormData(form);
    const run = await request('run',{
      app:app.value,suite:suite.value,program:program.value,
      browsers:fields.getAll('browser'),devices:fields.getAll('device'),
      jobs:Number(fields.get('jobs')),seed:Number(fields.get('seed')),limit:Number(fields.get('limit')),
      provider:fields.get('provider'),reviewer:fields.get('reviewer'),routerModel:fields.get('routerModel'),
      providerJobs:fields.has('providerJobs') ? Number(fields.get('providerJobs')) : undefined,
      coalesceDecisions:fields.has('coalesceDecisions'), hosted:fields.has('hosted'),shots:fields.has('shots'),
    });
    currentId = run.id;
    byId('stop').disabled = false;
    renderRun(run);
    schedule();
  } catch (error) { showError('form-error',error); }
  finally { byId('start').disabled = false; }
});

byId('stop').addEventListener('click', async () => {
  byId('stop').disabled = true;
  try { await request('stop',{id:currentId}); }
  catch (error) { showError('form-error',error); byId('stop').disabled = false; }
});

const dialog = byId('profile-dialog');
const profile = byId('profile-form');
byId('add-profile').addEventListener('click', () => { showError('profile-error'); dialog.showModal(); });
byId('cancel-profile').addEventListener('click', () => dialog.close());
profile.addEventListener('submit', async event => {
  event.preventDefault();
  showError('profile-error');
  try {
    const added = await request('profile',Object.fromEntries(new FormData(profile)));
    await refresh(added.id);
    profile.reset();
    dialog.close();
  } catch (error) { showError('profile-error',error); }
});
refresh().catch(error => showError('form-error',error));
