// Node exposes some browser globals as getter-only properties. Preserve their
// descriptors instead of assigning values or turning missing globals into keys.
export function mockGlobals(values, target = globalThis) {
  const originals = new Map(
    Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(target, key)]),
  );
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(target, key, {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    });
  }
  return () => {
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else delete target[key];
    }
  };
}
