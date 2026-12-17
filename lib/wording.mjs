const fields = ['visibleText', 'accessibleName', 'accessibleDescription'];

export function validateWording(steps, where, explicitLocator) {
  const ids = new Set();
  for (const step of steps) {
    if (step.do !== 'wording') continue;
    const requested = fields.filter(key => Object.hasOwn(step, key));
    if (typeof step.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(step.id)
        || ids.has(step.id) || !explicitLocator(step) || !requested.length
        || requested.some(key => typeof step[key] !== 'string' || (!step[key].trim() && !(key === 'accessibleDescription' && step[key] === '')))) {
      throw Error('A wording step needs a unique checkpoint id, a target and expected wording in ' + where + '.');
    }
    ids.add(step.id);
  }
}

// This runs inside the page. Keep observed words inside the page.
// Text in a one-pixel accessibility span can be part of a valid accessible name.
function observe(element, expected) {
  const win = element.ownerDocument.defaultView;
  const normalize = s => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const parentOf = n => n.assignedSlot ?? n.parentElement ?? n.getRootNode().host;
  const opacityZero = /(?:^|\s)opacity\(\s*(?:0+(?:\.0*)?|\.0+)%?\s*\)/i;
  const transparent = color => color === 'transparent' || /(?:^rgba\([^)]*,|\/)\s*0(?:\.0+)?%?\s*\)$/.test(color);
  const boxes = [];
  const segmenter = expected === undefined ? null : new Intl.Segmenter(undefined, {granularity: 'grapheme'});

  function read(node) {
    const parent = node.parentElement;
    const text = node.data;
    if (!parent || !text) return '';
    // A display:contents wrapper has no box. Its text can still be drawn,
    // inherit hidden ink, or be clipped by an ancestor with a box.
    const style = win.getComputedStyle(parent);
    let box = parent;
    while (box && win.getComputedStyle(box).display === 'contents') box = parentOf(box);
    if (style.visibility !== 'visible' || !box?.checkVisibility({opacityProperty:true, checkOpacity:true})) return '';
    if (transparent(style.color) || transparent(style.webkitTextFillColor || '')) return '';
    const view = win.visualViewport;
    const x = view?.offsetLeft ?? 0, y = view?.offsetTop ?? 0;
    let left = x, top = y, right = x + (view?.width ?? win.innerWidth), bottom = y + (view?.height ?? win.innerHeight);
    for (let p = parent; p; p = parentOf(p)) {
      const css = win.getComputedStyle(p);
      if (opacityZero.test(css.filter)) return '';
      if (css.display === 'inline' || css.display === 'contents') continue;
      const r = p.getBoundingClientRect();
      if (css.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
      if (css.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    }
    if (right-left <= 1 || bottom-top <= 1) return '';
    const range = node.ownerDocument.createRange();
    const root = parent.getRootNode();
    let value = '';
    for (const {segment,index} of segmenter.segment(text)) {
      if (!segment.trim()) { value += segment; continue; }
      range.setStart(node,index);
      range.setEnd(node,index+segment.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width || rect.height <= 1 || rect.left < left-1 || rect.right > right+1
          || rect.top < top-1 || rect.bottom > bottom+1) continue;
      const hit = root.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2);
      if (!hit || (parent !== hit && !(style.pointerEvents === 'none' && hit.contains(parent)))) continue;
      value += segment;
      // One covered digit can make two otherwise distinct choices identical.
      // The range and paint checks must use the same character boundaries.
      boxes.push({left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom});
    }
    return value;
  }
  function textOf(el) {
    const parts = [];
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) parts.push(read(node));
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const split = node.localName === 'br' || ['block','flex','grid','list-item'].includes(win.getComputedStyle(node).display);
        const content = textOf(node);
        parts.push(split ? ' '+content+' ' : content);
      }
    }
    return parts.join('');
  }
  const matches = () => {
    boxes.length = 0;
    return expected === undefined || normalize(textOf(element)) === normalize(expected);
  };
  const visible = matches();
  const initial = JSON.stringify(boxes);
  // Playwright resolves locators on each assertion. Reject a switch to a
  // replacement node or two different states of the same control.
  let changed = false;
  const observer = new MutationObserver(() => { changed = true; });
  function references() {
    const nodes = new Set([element, ...(element.labels ?? [])]);
    for (const name of ['aria-labelledby','aria-describedby']) {
      for (const id of (element.getAttribute(name) ?? '').split(/\s+/).filter(Boolean)) {
        const target = element.getRootNode().getElementById(id);
        if (target) nodes.add(target);
      }
    }
    return nodes;
  }
  const related = references();
  for (const target of related) {
    observer.observe(target,{subtree:true,childList:true,characterData:true,attributes:true});
  }
  return {
    crop: visible ? boxes : [],
    finish(nodes) {
      const current = references();
      const stable = related.size === current.size && [...related].every(node => current.has(node))
        && !changed && !observer.takeRecords().length && nodes.length === 1
        && nodes[0] === element && element.isConnected && matches() === visible && JSON.stringify(boxes) === initial;
      return {stable, visible};
    },
    stop() { observer.disconnect(); }
  };
}

// A uniform patch can hide one character while the text still wins hit
// testing. Read a single viewport crop and keep it out of the case record.
async function painted(page, boxes) {
  if (!boxes.length) return false;
  const x = Math.floor(Math.min(...boxes.map(b=>b.left)));
  const y = Math.floor(Math.min(...boxes.map(b=>b.top)));
  const width = Math.ceil(Math.max(...boxes.map(b=>b.right))) - x;
  const height = Math.ceil(Math.max(...boxes.map(b=>b.bottom))) - y;
  const {default:{PNG}} = await import('pngjs');
  const png = await page.screenshot({type:'png',scale:'css',caret:'initial',clip:{x,y,width,height}});
  const image = PNG.sync.read(png);
  if (image.width !== width || image.height !== height) return false;
  return boxes.every(box => {
    // A range can include the neighbouring column, even after rounding.
    // Leave one pixel of margin where the cell is wide enough to allow it.
    const inset = box.right - box.left >= 6 ? 1 : 0;
    const left = Math.round(box.left) - x + inset;
    const right = Math.max(left+1, Math.round(box.right) - x - inset);
    const top = Math.floor(box.top) - y, bottom = Math.ceil(box.bottom) - y;
    const start = (top*width+left)*4;
    for (let row=top; row<bottom; row++) {
      for (let col=left; col<right; col++) {
        const offset = (row*width+col)*4;
        for (let channel=0; channel<3; channel++) {
          if (image.data[offset+channel] !== image.data[start+channel]) return true;
        }
      }
    }
    return false;
  });
}

export async function checkWording(t, target, step) {
  const result = {id:step.id};
  (t.result.wording ??= []).push(result);
  const fail = detail => Object.assign(Error(detail), {labType:'Wording'});
  const problems = [];
  let probe;
  try {
    if (await target.count() !== 1) {
      result.target = 'missing-or-ambiguous';
      throw fail('Expected exactly one target at the wording checkpoint.');
    }
    probe = await target.evaluateHandle(observe, step.visibleText, {timeout:1000});
    for (const [key, method, label] of [
      ['accessibleName','toHaveAccessibleName','accessible name'],
      ['accessibleDescription','toHaveAccessibleDescription','accessible description'],
    ]) {
      if (step[key] === undefined) continue;
      try {
        await t.expect(target)[method](step[key], {timeout:200});
        result[key] = true;
      } catch {
        result[key] = false;
        problems.push(label);
      }
    }
    const drawn = step.visibleText === undefined ||
      await painted(target.page(), await probe.evaluate(check => check.crop));
    const sample = await target.evaluateAll((nodes, check) => check.finish(nodes), probe);
    if (!sample.stable) {
      result.target = 'changed';
      throw fail('The wording target changed during the check. Wait for a stable screen before checking.');
    }
    if (step.visibleText !== undefined) {
      result.visibleText = sample.visible && drawn;
      if (!result.visibleText) problems.unshift('visible text');
    }
  } catch (error) {
    if (error.labType === 'Wording') throw error;
    result.target = 'unavailable';
    throw fail('Could not observe one target at the wording checkpoint.');
  } finally {
    if (probe) {
      await probe.evaluate(check => check.stop()).catch(() => {});
      await probe.dispose().catch(() => {});
    }
  }
  if (problems.length) throw fail('Unexpected '+problems.join(' and ')+'.');
}
