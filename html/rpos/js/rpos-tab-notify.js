/* ═══════════════════════════════════════════════════════════════
   FARHOLD OS — rpos-tab-notify.js
   ───────────────────────────────────────────────────────────────
   Module unifié de notification onglet :
   - Préfixe le <title> avec (N) quand il y a des unread
   - Génère un favicon canvas avec badge rouge si N > 0
   - Restore le titre/favicon original quand N revient à 0
   
   API publique :
     RPOSTabNotify.setUnread(n)     → met à jour le badge
     RPOSTabNotify.flash(2000)      → fait clignoter le titre 2s
     RPOSTabNotify.reset()          → restore l'état initial
   
   Auto-bootstrap au load : capture le titre et le favicon initiaux.
   ═══════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  if (window.RPOSTabNotify) return; // déjà chargé

  const Notify = {};

  // ─── État ───
  let originalTitle = '';
  let originalFaviconUrl = '';
  let currentUnread = 0;
  let flashTimer = null;
  let flashState = false;
  let lastSetTitle = ''; // pour détecter les changements externes (ex: fiche PJ qui set le titre après login)

  // ─── Favicon canvas (généré dynamiquement) ───
  // On dessine une icône 📡/RPOS de base + badge rouge en surimpression
  function drawFavicon(unread, flash) {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    // Fond : carré sombre avec bordure cyan
    ctx.fillStyle = '#0a1e36';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = '#00c8ff';
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, size - 3, size - 3);

    // Symbole RPOS : antenne stylisée 📡
    ctx.fillStyle = '#00c8ff';
    ctx.font = 'bold 36px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('📡', size / 2, size / 2 + 2);

    // Badge unread (cercle rouge en haut-droite)
    if (unread > 0) {
      const r = 20;
      const cx = size - r + 2;
      const cy = r - 2;

      // Anneau sombre pour contraste
      ctx.fillStyle = '#0a1e36';
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      // Cercle rouge (flash = jaune-rouge pour attirer l'œil)
      ctx.fillStyle = flash ? '#ffaa00' : '#ff3030';
      ctx.beginPath();
      ctx.arc(cx, cy, r - 3, 0, Math.PI * 2);
      ctx.fill();

      // Texte du nombre
      ctx.fillStyle = '#fff';
      const txt = unread > 99 ? '99+' : String(unread);
      const fontSize = unread > 9 ? 20 : 26;
      ctx.font = 'bold ' + fontSize + 'px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, cx, cy + 1);
    }

    return canvas.toDataURL('image/png');
  }

  function setFavicon(dataUrl) {
    // Retire les favicons existants pour éviter les conflits
    const olds = document.querySelectorAll('link[rel*="icon"]');
    olds.forEach(l => l.parentNode.removeChild(l));

    const link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/png';
    link.href = dataUrl;
    document.head.appendChild(link);
  }

  function restoreFavicon() {
    const olds = document.querySelectorAll('link[rel*="icon"]');
    olds.forEach(l => l.parentNode.removeChild(l));

    if (originalFaviconUrl) {
      const link = document.createElement('link');
      link.rel = 'icon';
      link.href = originalFaviconUrl;
      document.head.appendChild(link);
    }
    // Sinon : pas de favicon = comportement par défaut du navigateur
  }

  // ─── Gestion du titre ───
  function buildTitle(unread, flashing) {
    // Préserver le titre original (qui peut avoir changé après load,
    // par ex. une fiche de PJ fait document.title='Farhold OS // <PJ name>')
    const baseTitle = getEffectiveBaseTitle();
    if (unread <= 0) return baseTitle;
    if (flashing) return '★ NOUVEAU ★ ' + baseTitle;
    const prefix = unread > 99 ? '(99+)' : '(' + unread + ')';
    return prefix + ' ' + baseTitle;
  }

  // Si le titre courant n'est pas notre titre formatté (donc qqun
  // d'autre l'a changé), on met à jour notre baseTitle interne.
  function getEffectiveBaseTitle() {
    const cur = document.title;
    if (cur && cur !== lastSetTitle) {
      // Quelqu'un d'autre a modifié le titre — on met à jour notre référence
      // Mais on retire un éventuel préfixe (...) si on en mettait un avant
      const cleaned = cur.replace(/^\(\d+\+?\)\s+/, '')
                          .replace(/^★ NOUVEAU ★\s+/, '');
      originalTitle = cleaned;
    }
    return originalTitle;
  }

  function applyTitle() {
    const t = buildTitle(currentUnread, flashState);
    document.title = t;
    lastSetTitle = t;
  }

  // ─── API publique ───
  Notify.setUnread = function (n) {
    const num = Math.max(0, parseInt(n, 10) || 0);
    if (num === currentUnread && num === 0) {
      // Pas de changement, mais on s'assure que le favicon est cohérent
      // (cas où le titre a été modifié par un autre script)
    }
    currentUnread = num;
    applyTitle();
    try {
      setFavicon(drawFavicon(currentUnread, false));
    } catch (e) {
      // Si canvas/dataUrl échoue (très rare), tant pis pour le favicon
    }
  };

  Notify.flash = function (durationMs) {
    if (flashTimer) { clearInterval(flashTimer); flashTimer = null; }
    if (currentUnread <= 0) return;

    const totalMs = durationMs || 2000;
    const stepMs = 500;
    let elapsed = 0;
    flashState = true;
    applyTitle();
    try { setFavicon(drawFavicon(currentUnread, true)); } catch (e) {}

    flashTimer = setInterval(() => {
      elapsed += stepMs;
      flashState = !flashState;
      applyTitle();
      try { setFavicon(drawFavicon(currentUnread, flashState)); } catch (e) {}

      if (elapsed >= totalMs) {
        clearInterval(flashTimer);
        flashTimer = null;
        flashState = false;
        applyTitle();
        try { setFavicon(drawFavicon(currentUnread, false)); } catch (e) {}
      }
    }, stepMs);
  };

  Notify.reset = function () {
    currentUnread = 0;
    if (flashTimer) { clearInterval(flashTimer); flashTimer = null; }
    flashState = false;
    document.title = originalTitle;
    lastSetTitle = originalTitle;
    restoreFavicon();
  };

  // ─── Bootstrap : capturer l'état initial ───
  function capture() {
    originalTitle = document.title || '';
    lastSetTitle = originalTitle;
    const existing = document.querySelector('link[rel*="icon"]');
    originalFaviconUrl = existing ? existing.href : '';
  }

  // Capture au DOM ready (les fiches PJ modifient le titre après load,
  // donc on capture aussi un peu plus tard via getEffectiveBaseTitle)
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', capture);
  } else {
    capture();
  }

  window.RPOSTabNotify = Notify;
})();
