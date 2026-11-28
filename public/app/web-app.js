/* CifraPalco — só na versão web (srlakes.com.br/app), carregado depois do app.js.
   • guarda o app no aparelho para abrir sem internet (service worker)
   • instalação fácil: botão "Instalar" no Android; guia de 2 toques no iPhone
   • chegou pelo QR do show (/app/#palco): entra seguindo o admin
   • troca os botões de Wi-Fi (do APK com o PC) pela atualização pela internet */
(function () {
  'use strict';

  // ---- Offline -------------------------------------------------------------
  if ('serviceWorker' in navigator) {
    // Já tinha versão guardada? Então uma troca de service worker significa versão nova do programa.
    const tinhaVersao = !!navigator.serviceWorker.controller;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').then((reg) => {
        // Procura versão nova ao abrir e a cada 10 minutos (e ao voltar para o app)
        setInterval(() => reg.update().catch(() => {}), 10 * 60 * 1000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (tinhaVersao && window.cifrapalcoVersaoNova) window.cifrapalcoVersaoNova();
    });
  }

  // ---- Botões de Wi-Fi viram "Atualizar" ------------------------------------
  // Na fase de captura do documento: roda antes do clique do app.js (que abriria o Wi-Fi)
  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('#btnOpenWifiModal, #btnStripWifiSync, #btnMobileNavWifi')) return;
    e.preventDefault();
    e.stopPropagation();
    document.getElementById('btnOpenNuvemModal')?.click();
  }, true);
  ['btnStripWifiSync', 'btnMobileNavWifi'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (id === 'btnStripWifiSync') el.textContent = 'Atualizar';
    if (id === 'btnMobileNavWifi') {
      const rotulo = el.querySelector('span:last-child');
      if (rotulo) rotulo.textContent = 'Atualizar';
    }
  });

  // ---- Chegou pelo QR do show ------------------------------------------------
  if (/palco/.test(location.hash)) {
    history.replaceState(null, '', location.pathname);
    setTimeout(() => { if (window.cifrapalcoConvite) window.cifrapalcoConvite({ acao: 'palco' }); }, 900);
  }

  // ---- Instalar ---------------------------------------------------------------
  const instalado = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (instalado) return;

  const ua = navigator.userAgent;
  const ehIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const CHAVE_ADIADO = 'cifrapalco_instalar_adiado';
  const adiado = Number(localStorage.getItem(CHAVE_ADIADO) || 0);
  if (Date.now() - adiado < 3 * 24 * 3600 * 1000) return; // fechou o aviso há menos de 3 dias

  const css = document.createElement('style');
  css.textContent = `
    .instalar { position: fixed; left: 12px; right: 12px; bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 100001;
      display: flex; gap: 12px; align-items: center; padding: 14px 14px 14px 16px; border-radius: 16px;
      background: #0b1218; color: #f5ede0; border: 2px solid #f0b429; box-shadow: 0 14px 36px rgba(0,0,0,.45);
      font-family: "Rubik", "Nunito", system-ui, sans-serif; animation: instalar-sobe .35s ease-out; }
    @keyframes instalar-sobe { from { transform: translateY(30px); opacity: 0; } }
    .instalar img { width: 44px; height: 44px; border-radius: 10px; flex: none; }
    .instalar-texto { flex: 1; font-size: 14px; line-height: 1.35; }
    .instalar-texto strong { display: block; font-size: 15px; color: #4ec7c6; }
    .instalar-texto svg { width: 18px; height: 18px; vertical-align: -4px; color: #4ec7c6; }
    .instalar-btn { flex: none; border: 0; border-radius: 999px; padding: 11px 16px; font-weight: 800; font-size: 14px;
      background: #f0b429; color: #0b1218; cursor: pointer; }
    .instalar-fechar { flex: none; border: 0; background: transparent; color: #f5ede0; font-size: 22px; padding: 4px 6px; cursor: pointer; opacity: .7; }
    .instalar-seta { position: fixed; left: 50%; bottom: calc(2px + env(safe-area-inset-bottom)); z-index: 100001; transform: translateX(-50%);
      color: #f0b429; font-size: 26px; animation: instalar-pula 1s ease-in-out infinite; pointer-events: none; }
    @keyframes instalar-pula { 50% { transform: translate(-50%, 6px); } }
    .instalar.ios { bottom: calc(46px + env(safe-area-inset-bottom)); }
  `;
  document.head.appendChild(css);

  const ICONE_COMPARTILHAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/></svg>';

  function mostrar(html, comBotao) {
    const caixa = document.createElement('div');
    caixa.className = `instalar${ehIOS ? ' ios' : ''}`;
    caixa.setAttribute('role', 'dialog');
    caixa.innerHTML = `<img src="icone-192.png" alt=""><div class="instalar-texto">${html}</div>${comBotao ? '<button type="button" class="instalar-btn">Instalar</button>' : ''}<button type="button" class="instalar-fechar" aria-label="Agora não">×</button>`;
    document.body.appendChild(caixa);
    let seta = null;
    if (ehIOS) {
      seta = document.createElement('div');
      seta.className = 'instalar-seta';
      seta.textContent = '▼';
      document.body.appendChild(seta);
    }
    const fechar = () => { caixa.remove(); if (seta) seta.remove(); };
    caixa.querySelector('.instalar-fechar').addEventListener('click', () => {
      localStorage.setItem(CHAVE_ADIADO, String(Date.now()));
      fechar();
    });
    return { caixa, fechar };
  }

  if (ehIOS) {
    // A Apple não deixa instalar por botão: mostra os 2 toques, com a seta para o Compartilhar
    setTimeout(() => {
      mostrar(`<strong>Instale no iPhone</strong>Toque em ${ICONE_COMPARTILHAR} <b>Compartilhar</b> aqui embaixo e depois em <b>Adicionar à Tela de Início</b>.`, false);
    }, 4500);
    return;
  }

  // Android / Chrome: o navegador avisa quando dá para instalar com um toque
  window.addEventListener('beforeinstallprompt', (evento) => {
    evento.preventDefault();
    setTimeout(() => {
      const { caixa, fechar } = mostrar('<strong>Instalar o CifraPalco</strong>Fica na tela inicial e abre sem internet no palco.', true);
      caixa.querySelector('.instalar-btn').addEventListener('click', async () => {
        fechar();
        evento.prompt();
        try { await evento.userChoice; } catch {}
      });
    }, 3500);
  });
})();
