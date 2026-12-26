/** Runtime asset published next to release host files, no SPFx globals. */
export async function prepareRuntimeHost({ root, options, layout, cssUrl, signal }) {
  if (!root?.ownerDocument || typeof layout?.applyMseLayout !== 'function') throw new TypeError('Explicit root/document/layout required.');
  const document = root.ownerDocument;
  const link = document.createElement('link');
  link.rel = 'stylesheet'; link.href = cssUrl;
  const parent = root.parentNode;
  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-spmiddle-host', '');
  wrapper.setAttribute('data-spmiddle-layout', 'FullBleed');
  wrapper.setAttribute('data-spmiddle-instance', 'spjoomla-site');
  parent.insertBefore(wrapper, root); wrapper.appendChild(root);
  let controller, disposed = false;
  const dispose = () => {
    if (disposed) return; disposed = true;
    signal?.removeEventListener('abort', dispose);
    controller?.dispose(); link.remove();
    if (wrapper.parentNode) { wrapper.parentNode.insertBefore(root, wrapper); wrapper.remove(); }
  };
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Host CSS timeout')), 10000);
      const finish = error => { clearTimeout(timer); link.removeEventListener('load', loaded); link.removeEventListener('error', failed); signal?.removeEventListener('abort', aborted); error ? reject(error) : resolve(); };
      const loaded = () => finish(); const failed = () => finish(new Error('Host CSS unavailable')); const aborted = () => finish(new Error('Host preparation aborted'));
      link.addEventListener('load', loaded); link.addEventListener('error', failed); signal?.addEventListener('abort', aborted, {once:true});
      document.head.appendChild(link); if (link.sheet) loaded(); if (signal?.aborted) aborted();
    });
    if (disposed || signal?.aborted || root.isConnected === false) throw new Error('Host preparation cancelled');
    controller = layout.applyMseLayout(wrapper);
    if (typeof controller?.dispose !== 'function') throw new TypeError('Layout controller invalid');
    signal?.addEventListener('abort', dispose, {once:true});
    return { options, dispose };
  } catch(error) { dispose(); throw error; }
}
