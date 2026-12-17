// Scope a pool to one run. It shares only unfinished requests with the same key and transport.
export function createDecisionPool({
  concurrency = 4, coalesce = false, coalesceMs = 1000, now = () => performance.now(),
} = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    throw Error('Choose a provider concurrency between 1 and 64.');
  }
  if (!Number.isFinite(coalesceMs) || coalesceMs < 0) throw Error('Choose a valid decision reuse window.');
  const queued = new Set();
  const transportMatches = new Map();
  const abortSubscriptions = new Map();
  const counts = {
    submissions:0, requests:0, completed:0, failed:0, shared:0,
    abortedQueued:0, abortedActive:0, cancelledRequests:0, peakInFlight:0,
  };
  let active = 0;
  let idle;

  function onIdle() {
    if (!active && !queued.size) return Promise.resolve();
    idle ??= Promise.withResolvers();
    return idle.promise;
  }

  function subscribe(signal, listener) {
    if (!signal) return () => {};
    let subscription = abortSubscriptions.get(signal);
    if (!subscription) {
      const listeners = new Set();
      const onAbort = () => { for (const notify of listeners) notify(); };
      subscription = {listeners,onAbort};
      abortSubscriptions.set(signal,subscription);
      signal.addEventListener('abort',onAbort,{once:true});
    }
    subscription.listeners.add(listener);
    return () => {
      subscription.listeners.delete(listener);
      if (subscription.listeners.size) return;
      signal.removeEventListener('abort',subscription.onAbort);
      abortSubscriptions.delete(signal);
    };
  }

  function forget(group) {
    const matches = transportMatches.get(group.transport);
    if (matches?.get(group.key) !== group) return;
    matches.delete(group.key);
    if (!matches.size) transportMatches.delete(group.transport);
  }

  function drain() {
    while (active < concurrency && queued.size) {
      const group = queued.values().next().value;
      queued.delete(group);
      void execute(group);
    }
    if (!active && !queued.size && idle) {
      idle.resolve();
      idle = undefined;
    }
  }

  async function execute(group) {
    group.started = now();
    group.id = ++counts.requests;
    active++;
    counts.peakInFlight = Math.max(active,counts.peakInFlight);
    const owner = group.waiters.values().next().value;
    try {
      owner.onRequest?.();
      const value = await group.perform(group.controller.signal);
      if (!group.controller.signal.aborted) counts.completed++;
      for (const waiter of group.waiters) {
        waiter.unsubscribe();
        waiter.resolve({
          value, requestId:group.id, requestIssued:waiter === owner,
          queueMs:Math.max(0,Math.round(group.started-waiter.enrolled)),
          coalesced:waiter !== owner,
        });
      }
    } catch (error) {
      if (!group.controller.signal.aborted) counts.failed++;
      for (const waiter of group.waiters) {
        waiter.unsubscribe();
        waiter.reject(error);
      }
    } finally {
      group.waiters.clear();
      forget(group);
      active--;
      drain();
    }
  }

  function submit({key, transport, signal, onRequest}, perform) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    counts.submissions++;
    const enrolled = now();
    let group = coalesce && key !== undefined ? transportMatches.get(transport)?.get(key) : undefined;
    if (group && enrolled-group.enrolled <= coalesceMs) counts.shared++;
    else {
      group = {key,transport,enrolled,perform,controller:new AbortController(),waiters:new Set()};
      if (coalesce && key !== undefined) {
        if (!transportMatches.has(transport)) transportMatches.set(transport,new Map());
        transportMatches.get(transport).set(key,group);
      }
      queued.add(group);
    }
    return new Promise((resolve,reject) => {
      const waiter = {enrolled,onRequest,resolve,reject};
      group.waiters.add(waiter);
      const cancel = () => {
        waiter.unsubscribe();
        group.waiters.delete(waiter);
        const waiting = group.started === undefined;
        if (waiting) counts.abortedQueued++;
        else counts.abortedActive++;
        reject(signal.reason);
        if (group.waiters.size) return;
        forget(group);
        if (waiting) queued.delete(group);
        else {
          counts.cancelledRequests++;
          group.controller.abort(signal.reason);
        }
      };
      waiter.unsubscribe = subscribe(signal,cancel);
      drain();
    });
  }

  return {
    submit,
    onIdle,
    stats: () => ({...counts, concurrency, coalesce, queued:queued.size, inFlight:active}),
  };
}
