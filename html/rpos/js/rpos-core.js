/* ═══════════════════════════════════════════════════════════════
   RPOS Core — Auth, Polling, État partagé
   Tous les modules RPOS utilisent window.RPOS
   ═══════════════════════════════════════════════════════════════ */

(function() {
  'use strict';

  // ─────────────────────────────────────────────────────────
  // Configuration
  // ─────────────────────────────────────────────────────────
  // L'API est servie via nginx (même host/port que les fichiers HTML).
  // Nginx fait le proxy_pass vers le container API en interne.
  // → URLs relatives, donc pas besoin de connaître le port du container.
  const API_BASE = '';

  const STORAGE_KEY = 'rpos_session_v1';
  const POLL_INTERVAL_ACTIVE = 3000;   // 3s quand fenêtre active
  const POLL_INTERVAL_IDLE = 15000;    // 15s quand fenêtre en arrière-plan
  const LONG_POLL_TIMEOUT = 25000;     // 25s max par requête long-poll

  // ─────────────────────────────────────────────────────────
  // Mapping PJ id → info display (côté front, pour éviter
  // de re-fetcher à chaque rendu)
  //
  // Populated from window.FarholdConfig.pjRoster, which the campaign's
  // own pages must define in an inline <script> BEFORE loading this
  // file (synchronous, no fetch — this module is used too early/too
  // often across the app to safely await an async config load).
  //
  // Example campaign setup, in each page's <head>:
  //   <script>
  //     window.FarholdConfig = {
  //       pjRoster: {
  //         alice: { name: 'Alice', color: '#00c8ff', email: 'alice@ship.iiss' },
  //         bob:   { name: 'Bob',   color: '#ffaa00', email: 'bob@ship.iiss' },
  //         mj:    { name: 'MJ',    color: '#ffaa00', email: 'mj@campaign.local' },
  //       }
  //     };
  //   </script>
  //   <script src="rpos-core.js"></script>
  // ─────────────────────────────────────────────────────────
  const PJ_INFO = (window.FarholdConfig && window.FarholdConfig.pjRoster) || {
    mj: { name: 'MJ', color: '#ffaa00', email: 'mj@campaign.local' },
  };

  // ─────────────────────────────────────────────────────────
  // Session : stockée en mémoire + localStorage pour persistance
  // ─────────────────────────────────────────────────────────
  let session = null;

  function loadSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) session = JSON.parse(raw);
    } catch (e) { session = null; }
    return session;
  }

  function saveSession(s) {
    session = s;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    } catch (e) {}
  }

  function clearSession() {
    session = null;
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }

  // ─────────────────────────────────────────────────────────
  // API : wrapper fetch avec auth automatique
  // Le token est envoyé À LA FOIS dans le header X-RPOS-Token
  // ET en query string (?token=...) comme fallback au cas où
  // nginx ne forwarde pas les headers custom.
  // ─────────────────────────────────────────────────────────
  async function api(path, opts) {
    opts = opts || {};
    opts.headers = opts.headers || {};
    opts.headers['Content-Type'] = 'application/json';
    if (session && session.token) {
      opts.headers['X-RPOS-Token'] = session.token;
    }
    if (opts.body && typeof opts.body !== 'string') {
      opts.body = JSON.stringify(opts.body);
    }
    // Construire l'URL — ajouter ?token=XXX comme fallback
    let url = path.startsWith('http') ? path : API_BASE + path;
    // N'ajouter le token query que pour les routes protégées (pas /login)
    if (session && session.token && !path.startsWith('/rpos/login')) {
      const sep = url.includes('?') ? '&' : '?';
      url += sep + 'token=' + encodeURIComponent(session.token);
    }
    let resp;
    try {
      resp = await fetch(url, opts);
    } catch (e) {
      throw new Error('NETWORK_ERROR: ' + e.message);
    }
    if (resp.status === 401) {
      // Token invalide → retour login
      clearSession();
      if (!window.location.pathname.endsWith('/login.html')) {
        window.location.href = '/rpos/login.html';
      }
      throw new Error('UNAUTHORIZED');
    }
    let data;
    try { data = await resp.json(); } catch (e) { data = {}; }
    if (!resp.ok) {
      const err = new Error(data.error || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ─────────────────────────────────────────────────────────
  // Login : échange token magique PJ contre session RPOS
  // ─────────────────────────────────────────────────────────
  async function login(token) {
    const data = await api('/rpos/login', {
      method: 'POST',
      body: { token: token }
    });
    saveSession({
      token: token,
      pj_id: data.pj_id,
      is_mj: data.is_mj || false,
      display_name: data.display_name,
      email: data.email,
      logged_at: Date.now()
    });
    return session;
  }

  function logout() {
    clearSession();
    window.location.href = '/rpos/login.html';
  }

  // ─────────────────────────────────────────────────────────
  // Require auth : appelée au chargement des pages protégées
  // ─────────────────────────────────────────────────────────
  function requireAuth() {
    loadSession();
    if (!session || !session.token) {
      // Pas de session → vers login (avec retour automatique après)
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.href = `/rpos/login.html?next=${next}`;
      return false;
    }
    return true;
  }

  // ─────────────────────────────────────────────────────────
  // PJ Info accessor
  // ─────────────────────────────────────────────────────────
  function pjInfo(id) {
    return PJ_INFO[id] || { name: id, color: '#5a7a8a', email: id + '@unknown' };
  }

  function allPjs() {
    return Object.keys(PJ_INFO).filter(k => k !== 'mj');
  }

  // ─────────────────────────────────────────────────────────
  // Long-poll : un seul poll actif à la fois par "channel"
  // Les apps appellent RPOS.subscribe('mail', handler) pour
  // recevoir les mises à jour.
  // ─────────────────────────────────────────────────────────
  const subscribers = {}; // channel → [{ handler, lastTs }]
  let pollers = {};       // channel → controller (AbortController)
  let isVisible = !document.hidden;

  document.addEventListener('visibilitychange', () => {
    isVisible = !document.hidden;
    // Relancer les pollers avec le nouveau délai
    for (const ch in subscribers) {
      restartPoller(ch);
    }
  });

  function subscribe(channel, handler) {
    if (!subscribers[channel]) {
      subscribers[channel] = [];
    }
    const entry = { handler: handler, lastTs: 0 };
    subscribers[channel].push(entry);
    // Démarrer le poller si pas déjà actif
    if (!pollers[channel]) {
      startPoller(channel);
    }
    // Retourne une fonction de désinscription
    return function unsubscribe() {
      subscribers[channel] = (subscribers[channel] || []).filter(e => e !== entry);
      if (subscribers[channel].length === 0) {
        stopPoller(channel);
      }
    };
  }

  async function startPoller(channel) {
    if (pollers[channel]) return;
    pollers[channel] = { stopped: false };
    pollLoop(channel);
  }

  function stopPoller(channel) {
    if (pollers[channel]) {
      pollers[channel].stopped = true;
      if (pollers[channel].abort) pollers[channel].abort.abort();
    }
    delete pollers[channel];
  }

  function restartPoller(channel) {
    stopPoller(channel);
    if (subscribers[channel] && subscribers[channel].length > 0) {
      startPoller(channel);
    }
  }

  async function pollLoop(channel) {
    while (pollers[channel] && !pollers[channel].stopped) {
      try {
        const subs = subscribers[channel] || [];
        if (subs.length === 0) break;
        // Le since est le min des lastTs (pour rattraper tous les subscribers)
        const since = Math.min(...subs.map(s => s.lastTs));
        const controller = new AbortController();
        pollers[channel].abort = controller;
        const timeout = setTimeout(() => controller.abort(), LONG_POLL_TIMEOUT + 5000);

        const data = await api(
          `/rpos/poll/${channel}?since=${since}&long=1`,
          { signal: controller.signal }
        );
        clearTimeout(timeout);

        if (pollers[channel] && !pollers[channel].stopped) {
          // Distribuer aux subscribers
          if (data && data.events && data.events.length > 0) {
            const maxTs = Math.max(...data.events.map(e => e.ts || 0));
            for (const sub of subs) {
              try { sub.handler(data.events); } catch (e) { console.error('RPOS handler error:', e); }
              if (maxTs > sub.lastTs) sub.lastTs = maxTs;
            }
          } else if (data && typeof data.now === 'number') {
            // Pas de nouveaux events mais le serveur nous donne son timestamp
            for (const sub of subs) {
              if (data.now > sub.lastTs) sub.lastTs = data.now;
            }
          }
        }
      } catch (e) {
        if (e.name === 'AbortError') {
          // Annulation propre, on continue
        } else if (e.message && e.message.startsWith('NETWORK_ERROR')) {
          // Erreur réseau, retry après délai
          await sleep(5000);
        } else {
          console.warn('RPOS poll error:', e);
          await sleep(2000);
        }
      }
      // Petit délai entre les polls
      const interval = isVisible ? POLL_INTERVAL_ACTIVE : POLL_INTERVAL_IDLE;
      await sleep(Math.min(interval, 500));
    }
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // ─────────────────────────────────────────────────────────
  // UI helpers
  // ─────────────────────────────────────────────────────────
  function toast(message, type) {
    type = type || 'info';
    const el = document.createElement('div');
    el.className = 'rpos-toast ' + type;
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.3s';
      setTimeout(() => el.remove(), 300);
    }, 3500);
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const diff = (now - d) / 1000;
    if (diff < 60) return 'À l\'instant';
    if (diff < 3600) return `Il y a ${Math.floor(diff / 60)} min`;
    if (diff < 86400 && d.getDate() === now.getDate()) {
      return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    }
    if (diff < 7 * 86400) {
      return d.toLocaleDateString('fr-FR', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }

  function fmtImperialDate() {
    // Date impériale simulée pour ambiance — basée sur l'heure réelle
    const d = new Date();
    const year = 1105;
    const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${year}-${String(dayOfYear).padStart(3, '0')} · ${hh}:${mm}`;
  }

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function $(sel, root) {
    return (root || document).querySelector(sel);
  }
  function $$(sel, root) {
    return Array.from((root || document).querySelectorAll(sel));
  }

  // ─────────────────────────────────────────────────────────
  // Status bar : injecter automatiquement dans toutes les pages
  // ─────────────────────────────────────────────────────────
  function renderStatusBar() {
    if (!session) return;
    let bar = document.getElementById('rpos-statusbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'rpos-statusbar';
      bar.className = 'rpos-statusbar';
      document.body.insertBefore(bar, document.body.firstChild);
    }
    const info = pjInfo(session.pj_id);
    bar.innerHTML = `
      <div class="rpos-statusbar-left">
        <span><span class="rpos-status-dot"></span>RPOS v1.0</span>
        <span class="rpos-user">${escapeHtml(session.display_name || info.name)}</span>
        ${session.is_mj ? '<span class="rpos-badge rpos-badge-amber">MJ</span>' : ''}
      </div>
      <div class="rpos-statusbar-right">
        <span class="rpos-clock" id="rpos-clock">${fmtImperialDate()}</span>
      </div>
    `;
    // Update clock every minute
    if (!window._rposClockTimer) {
      window._rposClockTimer = setInterval(() => {
        const c = document.getElementById('rpos-clock');
        if (c) c.textContent = fmtImperialDate();
      }, 60000);
    }
  }

  // ─────────────────────────────────────────────────────────
  // Initialize : appelé au chargement des pages
  // ─────────────────────────────────────────────────────────
  function init(opts) {
    opts = opts || {};
    loadSession();
    if (opts.requireAuth !== false) {
      if (!requireAuth()) return false;
    }
    if (opts.statusBar !== false && session) {
      renderStatusBar();
    }
    return true;
  }

  // ─────────────────────────────────────────────────────────
  // EXPORT
  // ─────────────────────────────────────────────────────────
  window.RPOS = {
    // Config
    API_BASE: API_BASE,

    // Session
    get session() { return session; },
    login: login,
    logout: logout,
    requireAuth: requireAuth,
    init: init,

    // API
    api: api,

    // PJ info
    pjInfo: pjInfo,
    allPjs: allPjs,

    // Polling
    subscribe: subscribe,

    // UI helpers
    toast: toast,
    fmtTime: fmtTime,
    fmtImperialDate: fmtImperialDate,
    escapeHtml: escapeHtml,
    renderStatusBar: renderStatusBar,
    $: $,
    $$: $$,
  };
})();
