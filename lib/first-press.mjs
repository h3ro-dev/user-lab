import {randomUUID} from 'node:crypto';

const channels = new WeakMap();

async function channelFor(page) {
  if (!channels.has(page)) {
    const channel = {name: '__userLabPress_' + randomUUID().replaceAll('-', '')};
    const installed = page.exposeBinding(channel.name, (source, token, onTarget) => {
      if (source.frame === page.mainFrame() && channel.pending?.token === token) {
        channel.pending.resolve(onTarget ? 'intended' : 'other');
      }
    }).then(() => channel);
    channels.set(page, installed);
  }
  return channels.get(page);
}

// This callback executes inside the browser. Both checks need the same paint
// rules. CSS filters can hide a subtree without changing its opacity property.
function inspectPress(element, options) {
  const outcome = Array.isArray(element);
  if (outcome) {
    if (element.length > 1) throw new Error('Expected one outcome');
    element = element[0];
  }
  const unavailable = () => outcome ? false : {point: null, stop() {}};
  if (!element || !element.checkVisibility({
    opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true,
  })) return unavailable();
  for (let parent = element; parent; parent = parent.assignedSlot ?? parent.parentElement ?? parent.getRootNode().host) {
    const filter = getComputedStyle(parent).filter;
    if (/(?:^|\s)opacity\(\s*(?:0+(?:\.0*)?|\.0+)%?\s*\)/i.test(filter)) return unavailable();
  }
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return unavailable();
  const view = window.visualViewport;
  const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
  const right = left + (view?.width ?? innerWidth), bottom = top + (view?.height ?? innerHeight);
  if (outcome) {
    return rect.right > left && rect.bottom > top && rect.left < right && rect.top < bottom;
  }
  const {name, token, touch} = options;
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (x < left || y < top || x >= right || y >= bottom) return unavailable();
  const controller = new AbortController();
  window.addEventListener('pointerdown', event => {
    if (!event.isTrusted || event.pointerType !== (touch ? 'touch' : 'mouse')) return;
    controller.abort();
    window[name](token, event.composedPath().includes(element)).catch(() => {});
  }, {capture: true, signal: controller.signal});
  return {point: {x, y}, stop: () => controller.abort()};
}

// Check immediately, before a physical press can change the page.
export async function outcomeInView(locator) {
  return locator.evaluateAll(inspectPress);
}

export async function firstPress(locator, touch) {
  const page = locator.page();
  const channel = await channelFor(page);
  const token = randomUUID();
  const observation = Promise.withResolvers();
  channel.pending = {token, resolve: observation.resolve};
  let monitor, timer;
  try {
    monitor = await locator.evaluateHandle(inspectPress, {name: channel.name, token, touch}, {timeout: 1500});
    const point = await monitor.evaluate(state => state.point);
    if (!point) return 'unavailable';

    if (touch) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => resolve('unobserved'), 1000);
    });
    return await Promise.race([observation.promise, deadline]);
  } finally {
    clearTimeout(timer);
    channel.pending = undefined;
    if (monitor) {
      await monitor.evaluate(state => state.stop()).catch(() => {});
      await monitor.dispose().catch(() => {});
    }
  }
}
