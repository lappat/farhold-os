/* ═══════════════════════════════════════════════════════════════
   FARHOLD OS — pj_rpos_widget.js
   ───────────────────────────────────────────────────────────────
   Widget léger ajouté aux pages PJ pour accès direct à RPOS.
   
   Fonctions :
   1. Détecte le PJ courant via window.location.pathname
   2. Mappe PJ → token RPOS
   3. Insère un bouton "📡 RPOS" dans le header de la fiche
   4. Affiche un badge unread combiné (mail + chat) mis à jour via
      polling léger toutes les 30s
   5. Au clic : ouvre /rpos/login.html?t=<token> dans un NOUVEL ONGLET
   
   Approche : strictement additif, zéro modification de la fiche.
   Le widget cherche .hdr-right et y ajoute son élément avant le
   bouton ⌂ ACCUEIL existant.
   ═══════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  // ─── Mapping PJ → token RPOS ───
  // Tokens come from window.FarholdConfig.pjTokens, set by the campaign's
  // own config script (see rpos-core.js header for the config pattern).
  // These tokens are shared via player-facing URLs (Discord/DM) — not
  // cryptographic secrets by design, but still campaign-specific and
  // must never be hardcoded in the public engine source.
  const PJ_RPOS_TOKENS = (window.FarholdConfig && window.FarholdConfig.pjTokens) || {};

  // ─── Détection du PJ courant (filename = id PJ) ───
  function detectPj() {
    const path = window.location.pathname.toLowerCase();
    const file = path.split('/').pop().replace('.html', '');
    if (PJ_RPOS_TOKENS[file]) return file;
    return null;
  }

  const pjId = detectPj();
  if (!pjId) {
    console.warn('[pj_rpos_widget] PJ non détecté — widget désactivé.');
    return;
  }
  const token = PJ_RPOS_TOKENS[pjId];

  // ─── Insertion du bouton dans le header ───
  function insertButton() {
    const hdrRight = document.querySelector('.hdr-right');
    if (!hdrRight) {
      console.warn('[pj_rpos_widget] .hdr-right introuvable — retry...');
      return false;
    }
    if (document.getElementById('rposPjBtn')) return true; // déjà inséré

    // Trouver le bouton ⌂ ACCUEIL pour s'insérer juste avant lui
    const homeBtn = hdrRight.querySelector('.home-btn');

    const wrap = document.createElement('span');
    wrap.id = 'rposPjBtnWrap';
    wrap.style.cssText = 'position:relative;display:inline-block;margin-right:4px;';

    const btn = document.createElement('a');
    btn.id = 'rposPjBtn';
    btn.href = '/rpos/login.html?t=' + encodeURIComponent(token);
    btn.target = '_blank';
    btn.rel = 'noopener';
    btn.title = 'Ouvrir RPOS (mail + chat) dans un nouvel onglet';
    btn.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'gap:5px',
      'background:transparent',
      'border:1px solid var(--cyan, #00c8ff)',
      'color:var(--cyan, #00c8ff)',
      "font-family:var(--orb, 'Orbitron', sans-serif)",
      'font-size:10px',
      'letter-spacing:1.5px',
      'padding:5px 10px',
      'border-radius:2px',
      'text-decoration:none',
      'cursor:pointer',
      'transition:background 0.15s, color 0.15s',
    ].join(';');
    btn.innerHTML = '📡 RPOS';

    btn.addEventListener('mouseenter', () => {
      btn.style.background = 'rgba(0,200,255,0.12)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'transparent';
    });

    // Badge unread (initialement caché)
    const badge = document.createElement('span');
    badge.id = 'rposPjBadge';
    badge.style.cssText = [
      'position:absolute',
      'top:-6px',
      'right:-6px',
      'background:var(--red, #ff3030)',
      'color:#fff',
      "font-family:var(--mono, 'Share Tech Mono', monospace)",
      'font-size:9px',
      'font-weight:bold',
      'padding:1px 5px',
      'border-radius:8px',
      'min-width:14px',
      'text-align:center',
      'border:1px solid var(--bg, #0a1e36)',
      'box-shadow:0 0 6px rgba(255,48,48,0.6)',
      'pointer-events:none',
      'display:none',
      'line-height:1.2',
      'z-index:2',
    ].join(';');
    badge.textContent = '0';

    wrap.appendChild(btn);
    wrap.appendChild(badge);

    if (homeBtn) {
      hdrRight.insertBefore(wrap, homeBtn);
    } else {
      hdrRight.appendChild(wrap);
    }
    return true;
  }

  // ─── Compteur unread combiné (mail + chat) ───
  async function fetchUnreadCount() {
    try {
      // Mail
      const mailRes = await fetch('/rpos/mail/inbox', {
        headers: { 'X-RPOS-Token': token },
        cache: 'no-store',
      });
      let mailUnread = 0;
      if (mailRes.ok) {
        const mData = await mailRes.json();
        mailUnread = (mData.messages || []).filter(m => {
          const reads = m.read_by || [];
          return !reads.includes(pjId);
        }).length;
      }
      // Chat
      const chatRes = await fetch('/rpos/chat/threads', {
        headers: { 'X-RPOS-Token': token },
        cache: 'no-store',
      });
      let chatUnread = 0;
      if (chatRes.ok) {
        const cData = await chatRes.json();
        chatUnread = (cData.threads || []).reduce(
          (acc, t) => acc + (t.unread || 0), 0
        );
      }
      return mailUnread + chatUnread;
    } catch (e) {
      // Si l'API RPOS est down, on n'affiche juste pas de badge
      return 0;
    }
  }

  function setBadge(count) {
    const badge = document.getElementById('rposPjBadge');
    if (!badge) return;
    if (count > 0) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.style.display = '';
    } else {
      badge.style.display = 'none';
    }
    // Notification onglet (titre + favicon)
    if (window.RPOSTabNotify) {
      window.RPOSTabNotify.setUnread(count);
    }
  }

  // ─── Chargement dynamique du module de notification onglet ───
  // Le module est servi depuis /rpos/js/rpos-tab-notify.js
  // (pas besoin de configuration nginx supplémentaire, c'est dans /rpos/)
  function loadTabNotifyModule() {
    if (window.RPOSTabNotify) return;
    const s = document.createElement('script');
    s.src = '/rpos/js/rpos-tab-notify.js?v=20260604';
    s.async = true;
    document.head.appendChild(s);
  }

  async function refreshBadge() {
    const n = await fetchUnreadCount();
    setBadge(n);
  }

  // ─── Bootstrap : insertion + démarrage du polling ───
  let lastSeenCount = 0;

  async function refreshBadgeWithFlash() {
    const n = await fetchUnreadCount();
    // Flash si nouveau message détecté
    if (n > lastSeenCount && lastSeenCount >= 0 && window.RPOSTabNotify) {
      window.RPOSTabNotify.flash(2500);
    }
    lastSeenCount = n;
    setBadge(n);
  }

  function bootstrap() {
    // Charge le module de notif onglet (titre + favicon)
    loadTabNotifyModule();

    // .hdr-right existe dès DOMContentLoaded (même si #ficheScreen est caché
    // tant que le PJ n'est pas loggué — le bouton sera invisible mais prêt)
    if (!insertButton()) {
      // Fallback ultime au cas où la fiche a une structure inattendue
      setTimeout(bootstrap, 1000);
      return;
    }
    refreshBadgeWithFlash();

    // Refresh badge toutes les 30s (léger, pas de long-polling pour ne pas
    // surcharger l'onglet fiche qui a déjà ses propres pollings)
    setInterval(refreshBadgeWithFlash, 30000);

    // Refresh aussi quand la fenêtre redevient visible (retour de l'onglet RPOS)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshBadgeWithFlash();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
