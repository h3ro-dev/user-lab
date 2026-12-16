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
          x >= left + width || y >= top + height || getComputedStyle(element).visibility !== 'visible') {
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
