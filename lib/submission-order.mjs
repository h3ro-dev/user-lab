// Observe one mounted control in one document. The application reports the
// opaque ID at queue entry via CustomEvent(eventName, {detail: {id}}).
// No form fields, request bodies or clock comparisons are needed.
export async function observeSubmissionOrder(control, eventName) {
  if (typeof eventName !== 'string' || !eventName.trim() || eventName === 'click') {
    throw new TypeError('Choose a distinct queue event name');
  }
  const monitor = await control.evaluateHandle((button, name) => {
    const controller = new AbortController();
    const options = {capture:true, signal:controller.signal};
    const events = [];
    window.addEventListener('click', event => {
      if (event.isTrusted && event.composedPath().includes(button)) {
        events.push({kind:'press'});
      }
    }, options);
    window.addEventListener(name, event => {
      const id = event.detail?.id;
      events.push({kind:'queued', id:typeof id === 'string' && id.length ? id : null});
    }, options);
    return {events, stop:() => controller.abort()};
  }, eventName);
  return {
    read:() => monitor.evaluate(state => state.events),
    async dispose() {
      try {
        await monitor.evaluate(state => state.stop());
      } finally {
        await monitor.dispose();
      }
    },
  };
}
