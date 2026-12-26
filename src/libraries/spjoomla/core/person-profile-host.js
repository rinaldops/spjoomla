/** Runtime-only host port. Never resolve it from module settings or site config. */
export function validatePersonProfileHost(port) {
  if (port === undefined || port === null) return undefined;
  const own = (object, key) => {
    const descriptor = object && Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new TypeError('personProfileHost requer propriedades próprias estáticas.');
    return descriptor.value;
  };
  if (typeof port !== 'object' || Array.isArray(port) || own(port, 'apiVersion') !== 1) throw new TypeError('personProfileHost requer apiVersion 1.');
  const capabilities = own(port, 'capabilities');
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) throw new TypeError('personProfileHost requer capabilities api1.');
  for (const key of ['attach', 'dispose', 'abort']) {
    if (own(capabilities, key) !== true) throw new TypeError(`personProfileHost requer capacidade ${key}.`);
  }
  for (const key of ['open', 'expandedModal']) {
    if (typeof own(capabilities, key) !== 'boolean') throw new TypeError(`personProfileHost requer capacidade ${key} booleana.`);
  }
  for (const key of ['attach', 'open', 'dispose', 'abort']) {
    if (typeof own(port, key) !== 'function') throw new TypeError(`personProfileHost requer método ${key}.`);
  }
  return port;
}

export function assertPersonProfileHostOutsideConfig(config) {
  if (config && Object.hasOwn(config, 'personProfileHost')) throw new TypeError('personProfileHost é um port de runtime, não configuração serializável.');
}
