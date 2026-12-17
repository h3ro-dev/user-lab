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
  } else if (spec.visible === false && [spec.text,spec.value,spec.enabled,spec.hittable,spec.readable,spec.wholeWords].some(v=>v!==undefined)) {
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
    const hidden = style => Number(style.opacity) === 0 ||
      /(?:^|\s)opacity\(\s*(?:0+(?:\.0*)?|\.0+)%?\s*\)/i.test(style.filter);
    for (let node=el;node;node=node.assignedSlot ?? node.parentElement ?? node.getRootNode().host) {
      if (hidden(getComputedStyle(node))) return 'transparent';
    }
    if (!s.hittable && !s.readable && !s.wholeWords) return null;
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
    if (s.wholeWords) {
      const locale = el.closest('[lang]')?.lang || undefined;
      let tokenizer;
      try { tokenizer = new Intl.Segmenter(locale,{granularity:'word'}); }
      catch { tokenizer = new Intl.Segmenter(undefined,{granularity:'word'}); }

      // Preserve a word across ordinary inline markup. Separate block text
      // and explicit line breaks before segmenting the rendered text stream.
      const runs = [];
      let stream = '';
      function collect(element) {
        const style = getComputedStyle(element);
        if (style.display === 'none' || hidden(style)) return;
        const separate = element !== el && !['inline','contents'].includes(style.display);
        if (separate || element.tagName === 'BR') stream += '\n';
        for (const child of element.childNodes) {
          if (child.nodeType === Node.ELEMENT_NODE) collect(child);
          else if (child.nodeType === Node.TEXT_NODE && child.data && style.visibility === 'visible') {
            const start = stream.length;
            stream += child.data;
            runs.push({node:child,start,end:stream.length,lineHeight:parseFloat(style.lineHeight)});
          }
        }
        if (separate) stream += '\n';
      }
      collect(el);

      // Overflow clips at the scaled client area, inside borders and
      // scrollbars. Inspect each axis independently up to the viewport.
      const clips = new WeakMap();
      function clipping(element) {
        if (clips.has(element)) return clips.get(element);
        const parent = element.parentElement;
        const clip = parent ? {...clipping(parent)} : {left:0,top:0,right:innerWidth,bottom:innerHeight};
        const style = getComputedStyle(element);
        const {left,top,width,height} = element.getBoundingClientRect();
        if (element.clientWidth && style.overflowX !== 'visible') {
          const scale = width / (element.offsetWidth || width);
          const edge = left + element.clientLeft*scale;
          clip.left = Math.max(clip.left,edge);
          clip.right = Math.min(clip.right,edge+element.clientWidth*scale);
        }
        if (element.clientHeight && style.overflowY !== 'visible') {
          const scale = height / (element.offsetHeight || height);
          const edge = top + element.clientTop*scale;
          clip.top = Math.max(clip.top,edge);
          clip.bottom = Math.min(clip.bottom,edge+element.clientHeight*scale);
        }
        clips.set(element,clip);
        return clip;
      }

      const range = document.createRange();
      let runIndex = 0;
      let seen = false;
      for (const word of tokenizer.segment(stream)) {
        if (!word.isWordLike) continue;
        const end = word.index + word.segment.length;
        while (runs[runIndex]?.end <= word.index) runIndex++;
        let firstBox;
        for (let i=runIndex; i<runs.length && runs[i].start<end; i++) {
          const run = runs[i];
          range.setStart(run.node,Math.max(0,word.index-run.start));
          range.setEnd(run.node,Math.min(end,run.end)-run.start);
          for (const box of range.getClientRects()) {
            if (!box.width || !box.height) continue;
            seen = true;
            firstBox ??= box;
            const centerDistance = Math.abs((box.top+box.bottom)-(firstBox.top+firstBox.bottom))/2;
            if (centerDistance > Math.max(box.height,firstBox.height)/2) return 'word split across lines';
            const clip = clipping(run.node.parentElement);
            // A Range can include the font's full metrics outside its CSS line box.
            const verticalSlack = 1+Math.max(0,box.height-(run.lineHeight || box.height))/2;
            if (box.left<clip.left-1 || box.right>clip.right+1 ||
                box.top<clip.top-verticalSlack || box.bottom>clip.bottom+verticalSlack) {
              return 'word clipped';
            }
          }
        }
      }
      if (!seen) return 'no rendered words';

      // Some engines clamp a word subrange at the end of an ellipsized line.
      // The full text run retains that extent. Ignore non-word edge whitespace.
      for (const {node} of runs) {
        const text = node.data;
        const start = text.length-text.trimStart().length;
        const end = text.trimEnd().length;
        if (start >= end) continue;
        range.setStart(node,start);
        range.setEnd(node,end);
        const {left,right} = clipping(node.parentElement);
        for (const box of range.getClientRects()) {
          if (box.width && (box.left<left-1 || box.right>right+1)) return 'word clipped';
        }
      }
    }
    return null;
  }, spec, {timeout:750});
}

// A failed driver read cannot establish that a product control changed.
// Persist only a bounded cause label, never the error text or a field value.
function readFailure(error, page) {
  const text = String(error?.message ?? '');
  if (page.isClosed?.() || /has been closed|target closed|page crashed/i.test(text)) return 'closed';
  if (error?.name === 'TimeoutError' || /timed? ?out|timeout/i.test(text)) return 'timeout';
  if (/context was destroyed|cannot find context|navigat/i.test(text)) return 'navigation';
  if (/detached|not attached|strict mode violation/i.test(text)) return 'remount';
  return 'driver';
}

export async function observations(page, checks) {
  return await Promise.all(checks.map(async spec=>{
    let reason;
    try { reason = await inspect(page,spec); }
    catch (error) {
      const fault = readFailure(error,page);
      if (fault==='driver' && /selector|Unknown engine/.test(error.message)) throw error;
      return {target:label(spec),ok:false,reason:'observation unavailable ('+fault+')',fault};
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
        const hidden = style => Number(style.opacity) === 0 ||
          /(?:^|\s)opacity\(\s*(?:0+(?:\.0*)?|\.0+)%?\s*\)/i.test(style.filter);
        for (let node=el;node;node=node.assignedSlot ?? node.parentElement ?? node.getRootNode().host) {
          if (hidden(getComputedStyle(node))) return false;
        }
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
