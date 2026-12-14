export const label = spec => spec.name || spec.testId || spec.css || spec.exactText || spec.role;
export const locator = (page,spec) => spec.testId ? page.getByTestId(spec.testId)
  : spec.css ? page.locator(spec.css)
  : spec.exactText ? page.getByText(spec.exactText,{exact:true})
  : page.getByRole(spec.role, spec.name === undefined ? {} : {name:spec.name,exact:true});

export function validate(spec, action = false) {
  if (!spec || [spec.role,spec.css,spec.testId,spec.exactText].filter(Boolean).length !== 1
    || typeof label(spec) !== 'string') throw Error('Choose one role, css, exactText or testId per control.');
  if (action) {
    if (!['click','tap','fill','press','select'].includes(spec.op ?? 'click')) throw Error('Unknown action.');
    if (['fill','select'].includes(spec.op) && typeof spec.value !== 'string') throw Error('A value is required.');
    if (spec.op === 'press' && typeof spec.key !== 'string') throw Error('A key is required.');
    for (const check of [...(spec.before ?? []), ...(spec.after ?? [])]) validate(check);
  } else if (spec.visible === false && [spec.text,spec.value,spec.enabled,spec.hittable,spec.readable].some(v=>v!==undefined)) {
    throw Error('Use a separate check for visible content.');
  }
}

export function matches(a,b) {
  return ['role','name','testId','css','exactText','op','value','key'].every(k=>b[k] === undefined ||
    (k === 'op' ? a[k] ?? 'click' : a[k]) === b[k]);
}

// Visible text alone can belong to the wrong record, or sit under a fixed footer.
export async function inspect(page, spec) {
  const loc = locator(page,spec);
  const count = await loc.count();
  if (spec.visible === false) {
    for (let i=0;i<count;i++) if (await loc.nth(i).isVisible()) return 'unexpectedly visible';
    return null;
  }
  if (count !== 1) return count ? 'ambiguous ('+count+' matches)' : 'missing';
  if (!await loc.isVisible()) return 'hidden';
  if (spec.enabled !== undefined && await loc.isEnabled() !== spec.enabled) return 'wrong enabled state';
  return await loc.evaluate((el,s)=>{
    const text = (el.innerText ?? el.textContent ?? '').replace(/\s+/g,' ').trim();
    if (s.text !== undefined && !(s.exact ? text === s.text : text.includes(s.text))) return 'text differs';
    if (s.value !== undefined && el.value !== s.value) return 'value differs';
    if (s.checked !== undefined && (el.checked ?? (el.getAttribute('aria-checked') === 'true')) !== s.checked) return 'selection differs';
    for (const [key,value] of Object.entries(s.attributes ?? {})) {
      if (el.getAttribute(key) !== value) return 'attribute differs: '+key;
    }
    for (let node=el;node;node=node.parentElement) {
      if (Number(getComputedStyle(node).opacity) === 0) return 'transparent';
    }
    if (!s.hittable && !s.readable) return null;
    const r = el.getBoundingClientRect();
    const x = r.left+r.width/2, y = r.top+r.height/2;
    if (s.hittable && (!el.contains(document.elementFromPoint(x,y)) || el.closest('[inert]'))) return 'center covered or off screen';
    if (s.readable) {
      if (r.left < -1 || r.top < -1 || r.right > innerWidth+1 || r.bottom > innerHeight+1) return 'partially off screen';
      if (el.scrollWidth > el.clientWidth+1 && el.clientWidth || el.scrollHeight > el.clientHeight+1 && el.clientHeight) return 'content overflows';
      for (const u of [0.1,0.5,0.9]) {
        const hit = document.elementFromPoint(r.left+r.width*u,y);
        if (hit && !el.contains(hit) && !hit.contains(el)) return 'content covered';
      }
    }
    return null;
  }, spec, {timeout:750});
}

export async function observations(page, checks) {
  return await Promise.all(checks.map(async spec=>{
    let reason;
    try { reason = await inspect(page,spec); }
    catch (error) {
      if (page.isClosed() || /selector|Unknown engine/.test(error.message)) throw error;
      reason = 'control changed during check';
    }
    return {target:label(spec), ok:!reason, ...(reason ? {reason} : {})};
  }));
}

async function discover(page) {
  const options = [];
  for (const role of ['button','link','tab','checkbox']) {
    const all = await page.getByRole(role).all();
    for (const loc of all.slice(0,64)) {
      const snapshot = await loc.ariaSnapshot({timeout:400}).catch(()=>'');
      const name = snapshot.match(/^- [^ ]+ ("(?:[^"\\]|\\.)*")/m)?.[1];
      if (!name) continue;
      let decoded;
      try { decoded = JSON.parse(name); } catch { continue; }
      if (decoded && decoded.length <= 140) options.push({role,name:decoded,op:'click'});
    }
  }
  return options;
}

export async function candidates(page, allow, completed) {
  const choices = allow ?? await discover(page);
  const ready = await Promise.all(choices.map(async item=>{
    const spec = {op:'click',...item};
    if (completed.some(prev=>matches(prev,spec)) && !spec.repeat) return false;
    const loc = locator(page,spec);
    try {
      if (await loc.count() !== 1 || !await loc.isVisible() || !await loc.isEnabled({timeout:500})) return false;
      const available = await loc.evaluate(el=>{
        if (el.closest('[inert]') || el.matches('input[type=password]')) return false;
        const r = el.getBoundingClientRect();
        const x = r.left+r.width/2, y = r.top+r.height/2;
        if (x<0 || x>=innerWidth || y<0 || y>=innerHeight) return true; // Playwright can scroll.
        return el.contains(document.elementFromPoint(x,y));
      }, undefined, {timeout:500});
      return available && spec;
    } catch { return false; }
  }));
  return ready.filter(Boolean).slice(0,30);
}

export async function perform(page, spec, timeout) {
  const loc = locator(page,spec);
  const options = {timeout};
  switch (spec.op ?? 'click') {
    case 'click': return loc.click(options);
    case 'tap': return loc.tap(options);
    case 'fill': return loc.fill(spec.value,options);
    case 'select': return loc.selectOption({value:spec.value},options);
    case 'press': return loc.press(spec.key,options);
    default: throw Error('Unknown action.');
  }
}
