(function () {
  'use strict';
  const source = document.currentScript?.src;
  const stateKey = Symbol.for('spjoomla.version-bootstrap');
  const deadline = 15000;
  // SemVer 2.0.0: numeric identifiers have no leading zeroes; no URL/path syntax.
  const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

  function report(error) {
    const roots = [...document.querySelectorAll('[data-spjoomla-admin-root], [data-spjoomla-site]')];
    if (!roots.length) roots.push(document.body || document.documentElement);
    for (const root of roots) {
      let alert = root.querySelector('[data-spjoomla-bootstrap-error]');
      if (!alert) {
        alert = document.createElement('p');
        alert.setAttribute('data-spjoomla-bootstrap-error', '');
        alert.setAttribute('role', 'alert');
        root.appendChild(alert);
      }
      alert.textContent = `Não foi possível carregar o SPJOOMLA. ${error.message}`;
    }
    console.error('SPJOOMLA: bootstrap indisponível.');
  }

  function waitForAsset(element, append) {
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        element.removeEventListener('load', loaded);
        element.removeEventListener('error', failed);
        if (error) reject(error); else resolve();
      };
      const loaded = () => finish(element.disabled ? new Error('CSS de layout desabilitado.') : null);
      const failed = () => finish(new Error('Asset da release indisponível.'));
      const timer = setTimeout(() => finish(new Error('Tempo limite ao carregar asset da release.')), deadline);
      element.addEventListener('load', loaded);
      element.addEventListener('error', failed);
      if (append) {
        try { document.head.appendChild(element); } catch (error) { finish(error); }
      } else if (element.sheet) {
        loaded();
      }
    });
  }

  try {
    if (!source) throw new Error('Bootstrap externo ausente.');
    const ownURL = new URL(source);
    if (ownURL.origin !== location.origin || !/^https?:$/.test(ownURL.protocol) || ownURL.username || ownURL.password) {
      throw new Error('Bootstrap deve pertencer à mesma origem da página.');
    }
    const base = new URL('./', ownURL).href;
    const previous = document[stateKey];
    if (previous) {
      if (previous.base !== base) throw new Error('Bootstraps de destinos diferentes no mesmo documento.');
      if (previous.error) report(previous.error);
      return;
    }
    const state = { base, error: null };
    document[stateKey] = state;
    state.ready = Promise.resolve().then(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deadline);
      let version;
      try {
        const response = await fetch(new URL('.version', base).href, {
          cache: 'no-store', credentials: 'same-origin', mode: 'same-origin',
          redirect: 'error', signal: controller.signal
        });
        if (!response.ok) throw new Error('Arquivo .version indisponível.');
        version = (await response.text()).trim();
      } finally { clearTimeout(timer); }
      if (!semver.test(version)) throw new Error('Arquivo .version deve conter somente uma versão SemVer válida.');
      const release = new URL(`releases/${version}/host/`, base);
      const cssURL = new URL('spmiddle-layout/layout.css', release).href;
      const loaderURL = new URL('loader.js', release).href;
      if ([...document.scripts].some(script => script.src === loaderURL)) {
        throw new Error('Loader da release já presente; use somente o bootstrap estável.');
      }
      let css = [...document.querySelectorAll('link[rel="stylesheet"]')].find(link => link.href === cssURL);
      if (css?.disabled) throw new Error('CSS de layout desabilitado.');
      if (!css) {
        css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = cssURL;
        css.setAttribute('data-spjoomla-mse-layout', '');
        await waitForAsset(css, true);
      } else if (!css.sheet) {
        await waitForAsset(css, false);
      }
      const loader = document.createElement('script');
      loader.src = loaderURL;
      loader.async = false;
      await waitForAsset(loader, true);
    }).catch(error => {
      state.error = error;
      report(error);
    });
  } catch (error) { report(error); }
})();
