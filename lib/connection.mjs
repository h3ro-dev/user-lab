// Exercise a document's connectivity handlers without touching host networking.
// The two events share a JavaScript turn, before a promise or a render can
// clear the pending action. Real request assertions belong to the journey.
const valid = ({online, events = 1}) => typeof online === 'boolean' && (events === 1 || events === 2);

export function validateConnection(steps, name) {
  for (const step of steps) {
    if (step.do !== 'connection') continue;
    if (!valid(step)) {
      throw Error('A connection step in '+name+' needs online set to true or false and an optional events count of 1 or 2.');
    }
  }
}

export async function signalConnection(t, {online, events = 1}) {
  if (!valid({online, events})) throw Error('Invalid connection signal.');
  const result = {online, events, dispatched: 0};
  (t.result.connections ??= []).push(result);
  const fail = () => Object.assign(Error('The page could not report the requested connection state.'), {labType:'Connection'});
  try {
    const observed = await t.page.evaluate(({online, events}) => {
      const slot = Symbol.for('user-lab.connection');
      const saved = document[slot];
      // Restore the exact descriptor, including a custom getter supplied
      // by a test fixture, as soon as we return to the initial value.
      if (saved && online === saved.initial) {
        if (saved.descriptor) Object.defineProperty(navigator, 'onLine', saved.descriptor);
        else delete navigator.onLine;
        delete document[slot];
      } else if (navigator.onLine !== online) {
        if (!saved) {
          Object.defineProperty(document, slot, {configurable:true, value:{
            initial:navigator.onLine, descriptor:Object.getOwnPropertyDescriptor(navigator,'onLine')
          }});
        }
        Object.defineProperty(navigator, 'onLine', {configurable:true, value:online});
      }
      let dispatched = 0;
      while (dispatched < events && navigator.onLine === online) {
        window.dispatchEvent(new Event(online ? 'online' : 'offline'));
        dispatched++;
      }
      return {dispatched, matches:navigator.onLine === online};
    }, {online, events});
    result.dispatched = observed.dispatched;
    if (!observed.matches) throw fail();
  } catch {
    throw fail();
  }
  if (result.dispatched !== events) throw fail();
}
