const identifier = /^[a-z][a-z0-9._-]{0,63}$/i;

function requestPage(request) {
  if (request.serviceWorker()) return;
  // Playwright can see the first navigation before it has a frame for it.
  try { return request.frame().page(); }
  catch (error) { if (!request.isNavigationRequest()) throw error; }
}

export async function installVisitRoutes(context, {origins, onExternal, onError}) {
  const handlers = [];
  const pending = new Set();
  const stop = new AbortController();
  const {signal} = stop;

  // Keep the Playwright route installed for the context's lifetime. Updating
  // the match list leaves a pending request with its original handler.
  await context.route('**/*', route => {
    if (signal.aborted) return;
    let phase = 'origin';
    const task = (async () => {
      const request = route.request();
      const url = new URL(request.url());
      if (!origins.has(url.origin)) {
        onExternal(url.origin);
        return route.abort();
      }
      phase = 'forward';
      const page = handlers.length ? requestPage(request) : undefined;
      const match = page && handlers.find(entry => entry.page === page && entry.accept(url, request));
      if (!match) return route.continue();
      phase = match.name;
      if (match.once) match.remove();

      let settlement;
      const settle = method => (...args) => {
        if (signal.aborted) return Promise.resolve();
        if (settlement) throw Error('Route is already handled');
        settlement = route[method](...args);
        // The handler may do other work before awaiting the browser command.
        void settlement.catch(() => {});
        return settlement;
      };
      const {promise:closed, resolve:cancel} = Promise.withResolvers();
      signal.addEventListener('abort', cancel, {once:true});
      try {
        const actions = {forward:settle('continue'), fulfill:settle('fulfill'), abort:settle('abort'), signal};
        await Promise.race([match.handle(request, actions), closed]);
        if (signal.aborted) return;
        if (!settlement) {
          onError({phase, code:'unsettled'});
          await route.abort('failed').catch(() => {});
          return;
        }
        await settlement;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    })().catch(async error => {
      if (signal.aborted) return;
      const code = /already handled/i.test(error?.message) ? 'already-handled' : 'driver-error';
      onError({phase, code});
      if (code !== 'already-handled') await route.abort('failed').catch(() => {});
    });
    pending.add(task);
    return task.finally(() => pending.delete(task));
  });

  return {
    intercept(page, name, accept, handle, {once=false} = {}) {
      const remove = () => {
        const index = handlers.indexOf(entry);
        if (index !== -1) handlers.splice(index, 1);
      };
      const entry = {page, name:identifier.test(name) ? name : 'local', accept, handle, once, remove};
      handlers.unshift(entry);
      return remove;
    },
    async finish() {
      stop.abort();
      handlers.length = 0;
      while (pending.size) await Promise.all([...pending]);
    },
  };
}
