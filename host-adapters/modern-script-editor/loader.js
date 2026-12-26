(function(){
  'use strict';
  const source=document.currentScript?.src;
  if(!source)throw new TypeError('Loader externo do SPJOOMLA ausente.');
  const entry=new URL('./host.js',source);
  if(entry.origin!==location.origin || /__[A-Z_]+__/.test(entry.href))throw new TypeError('Configure a release local do SPJOOMLA.');
  import(entry.href).catch(()=>{
    const root=document.querySelector('[data-spjoomla-admin-root], [data-spjoomla-site]');
    if(root){root.textContent='Não foi possível carregar o host do SPJOOMLA.';root.setAttribute('role','alert');}
    console.error('SPJOOMLA: host indisponível.');
  });
})();
