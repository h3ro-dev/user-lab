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

// A zero-opacity node can pass Playwright's visibility and actionability checks.
// Read the outcome without auto-waiting for it to appear before the press.
export async function outcomeInView(locator) {
  return locator.evaluateAll(elements => {
    if (elements.length > 1) throw new Error('Expected one outcome');
    const el = elements[0];
    if (!el || !el.checkVisibility({
      opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true,
    })) return false;
    const rect = el.getBoundingClientRect();
    const view = window.visualViewport;
    const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
    return rect.width > 0 && rect.height > 0 && rect.right > left && rect.bottom > top &&
      rect.left < left + (view?.width ?? innerWidth) && rect.top < top + (view?.height ?? innerHeight);
  });
}

export async function firstPress(locator, touch) {
  const page = locator.page();
  const channel = await channelFor(page);
  const token = randomUUID();
  const observation = Promise.withResolvers();
  channel.pending = {token, resolve: observation.resolve};
  let monitor, timer;
  try {
    monitor = await locator.evaluateHandle((element, {name, token, touch}) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? innerWidth;
      const height = viewport?.height ?? innerHeight;
      if (!rect.width || !rect.height || x < left || y < top ||
          x >= left + width || y >= top + height || !element.checkVisibility({
            opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true,
          })) {
        return {point: null, stop() {}};
      }
      const controller = new AbortController();
      window.addEventListener('pointerdown', event => {
        if (!event.isTrusted || event.pointerType !== (touch ? 'touch' : 'mouse')) return;
        controller.abort();
        window[name](token, event.composedPath().includes(element)).catch(() => {});
      }, {capture: true, signal: controller.signal});
      return {point: {x, y}, stop: () => controller.abort()};
    }, {name: channel.name, token, touch}, {timeout: 1500});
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
