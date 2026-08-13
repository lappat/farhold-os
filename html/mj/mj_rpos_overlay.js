/* ═══════════════════════════════════════════════════════════════
   FARHOLD OS — mj_rpos_overlay.js
   ───────────────────────────────────────────────────────────────
   Overlay flottant RPOS pour le MJ — affiché sur toutes les pages /mj/.
   
   Fonctionnalités :
   - Panneau flottant glissable (position sauvée localStorage)
   - 3 compteurs : Mail unread, Chat unread, Drafts IA + Pending
   - Long-polling temps réel (chat + mail)
   - Mode replié → mini-badge 60x60 en bas-droite
   - Mode déplié → panneau ~280x320 avec actions rapides
   - Toast popup en bas-droite pour nouveaux drafts IA
   - 1-clic "Ouvrir console MJ" → bridge auto-login puis console MJ
     (passe par /mj/rpos-direct.html qui installe la session avant
     de rediriger ; aucun token visible dans l'URL)
   
   Inclusion : ajouter dans chaque page /mj/*.html :
     <script src="/mj_rpos_overlay.js?v=20260605"></script>
   
   Approche additive stricte. État sauvegardé : campaign_rpos_overlay_state
   ═══════════════════════════════════════════════════════════════ */

(function () {
  'use strict';

  if (window.__MJ_RPOS_OVERLAY_LOADED__) return;
  window.__MJ_RPOS_OVERLAY_LOADED__ = true;

  // ─── Token MJ (nginx Basic Auth sur /mj/ garantit déjà l'accès à cette page,
  // le token sert juste à s'authentifier auprès de l'API RPOS/Antinet) ───
  const MJ_TOKEN = (window.FarholdConfig && window.FarholdConfig.mjToken) || '';

  // ─── Configuration ───
  const POLL_LONG_TIMEOUT_MS = 35000;
  const POLL_RECONNECT_MS = 1500;
  const TOAST_DURATION_MS = 6000;
  const STORAGE_KEY = 'campaign_rpos_overlay_state';

  // ─── État ───
  const State = {
    collapsed: false,
    x: null,             // px depuis right
    y: null,             // px depuis bottom
    mailUnread: 0,
    chatUnread: 0,
    aiDrafts: 0,
    aiPending: 0,
    lastMailCheck: 0,
    lastChatVersion: 0,
    lastSeenDraftIds: new Set(), // pour ne pas toaster 2x le même draft
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const obj = JSON.parse(raw);
        State.collapsed = !!obj.collapsed;
        if (typeof obj.x === 'number') State.x = obj.x;
        if (typeof obj.y === 'number') State.y = obj.y;
      }
    } catch (e) {}
  }
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        collapsed: State.collapsed,
        x: State.x,
        y: State.y,
      }));
    } catch (e) {}
  }

  // ═══════════════════════════════════════════════════════════════
  // STYLES (injectés une seule fois)
  // ═══════════════════════════════════════════════════════════════
  function injectStyles() {
    if (document.getElementById('mj-rpos-overlay-style')) return;
    const css = `
.mjrpos-overlay {
  position: fixed;
  z-index: 99999;
  font-family: 'Inter', system-ui, sans-serif;
  font-size: 13px;
  color: #c8d4e0;
  user-select: none;
}
.mjrpos-overlay.expanded {
  width: 300px;
  background: linear-gradient(180deg, #0e1a2e 0%, #0a1018 100%);
  border: 1px solid #2a3a52;
  border-radius: 8px;
  box-shadow: 0 12px 32px rgba(0,0,0,0.6), 0 0 24px rgba(0,200,255,0.08);
  overflow: hidden;
}
.mjrpos-overlay.collapsed {
  width: 60px;
  height: 60px;
  background: #0a1018;
  border: 2px solid #00c8ff;
  border-radius: 50%;
  cursor: pointer;
  box-shadow: 0 6px 18px rgba(0,0,0,0.6), 0 0 16px rgba(0,200,255,0.25);
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.15s, box-shadow 0.15s;
}
.mjrpos-overlay.collapsed:hover {
  transform: scale(1.08);
  box-shadow: 0 8px 22px rgba(0,0,0,0.7), 0 0 26px rgba(0,200,255,0.5);
}
.mjrpos-collapsed-icon {
  font-size: 24px;
  color: #00c8ff;
}
.mjrpos-collapsed-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  background: #ff3030;
  color: #fff;
  font-family: 'JetBrains Mono', monospace;
  font-size: 11px;
  font-weight: bold;
  padding: 2px 6px;
  border-radius: 10px;
  min-width: 20px;
  text-align: center;
  border: 2px solid #0a1018;
  box-shadow: 0 0 8px rgba(255,48,48,0.7);
  display: none;
}
.mjrpos-collapsed-badge.show { display: block; }

.mjrpos-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  background: linear-gradient(90deg, #1a2532, #0e1a2e);
  border-bottom: 1px solid #2a3a52;
  cursor: move;
}
.mjrpos-head-title {
  font-family: 'JetBrains Mono', 'Courier New', monospace;
  font-size: 11px;
  letter-spacing: 2px;
  color: #00c8ff;
  text-transform: uppercase;
  font-weight: bold;
}
.mjrpos-head-actions {
  display: flex;
  gap: 4px;
}
.mjrpos-head-btn {
  background: transparent;
  color: #7a8a9c;
  border: 1px solid transparent;
  padding: 2px 8px;
  border-radius: 3px;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
}
.mjrpos-head-btn:hover {
  color: #fff;
  background: rgba(255,255,255,0.08);
}

.mjrpos-body {
  padding: 10px 14px 12px 14px;
}

.mjrpos-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  margin-bottom: 6px;
  background: rgba(0,0,0,0.25);
  border: 1px solid #1f2c40;
  border-radius: 4px;
  transition: border-color 0.12s;
}
.mjrpos-row:hover { border-color: #3a5070; }
.mjrpos-row.has-todo { border-color: #ffaa00; background: rgba(255,170,0,0.06); }
.mjrpos-row.urgent { border-color: #ff3030; background: rgba(255,48,48,0.06); }

.mjrpos-row-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.mjrpos-row-icon { font-size: 16px; }
.mjrpos-row-count {
  font-family: 'JetBrains Mono', monospace;
  font-size: 12px;
  font-weight: bold;
  padding: 2px 8px;
  background: #2a3a52;
  color: #c8d4e0;
  border-radius: 10px;
  min-width: 24px;
  text-align: center;
}
.mjrpos-row.has-todo .mjrpos-row-count { background: #ffaa00; color: #000; }
.mjrpos-row.urgent .mjrpos-row-count { background: #ff3030; color: #fff; }

.mjrpos-actions {
  margin-top: 8px;
  display: flex;
  gap: 6px;
  flex-direction: column;
}
.mjrpos-btn {
  background: transparent;
  color: #00c8ff;
  border: 1px solid #00c8ff;
  padding: 7px 10px;
  font-family: 'JetBrains Mono', monospace;
  font-size: 10px;
  letter-spacing: 1.5px;
  text-transform: uppercase;
  border-radius: 3px;
  cursor: pointer;
  text-align: center;
  text-decoration: none;
  display: block;
  transition: background 0.12s;
}
.mjrpos-btn:hover {
  background: rgba(0,200,255,0.15);
}
.mjrpos-btn-primary {
  background: #ffaa00;
  color: #000;
  border-color: #ffaa00;
  font-weight: bold;
}
.mjrpos-btn-primary:hover {
  background: #ffc340;
}

.mjrpos-status {
  margin-top: 8px;
  font-family: 'JetBrains Mono', monospace;
  font-size: 9px;
  color: #7a8a9c;
  text-align: center;
  letter-spacing: 1px;
}
.mjrpos-status .dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  background: #00ff88;
  border-radius: 50%;
  margin-right: 5px;
  vertical-align: middle;
  animation: mjrpos-pulse 2s infinite;
}
.mjrpos-status.disconnected .dot { background: #ff3030; animation: none; }

@keyframes mjrpos-pulse {
  0%, 100% { opacity: 0.5; }
  50%      { opacity: 1; }
}

/* ─── Toast popup ─── */
.mjrpos-toast-stack {
  position: fixed;
  bottom: 20px;
  right: 20px;
  z-index: 100000;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.mjrpos-toast {
  pointer-events: auto;
  width: 320px;
  background: linear-gradient(180deg, #1a2532, #0e1a2e);
  border: 1px solid #ffaa00;
  border-left: 4px solid #ffaa00;
  border-radius: 5px;
  padding: 10px 12px;
  color: #c8d4e0;
  box-shadow: 0 8px 24px rgba(0,0,0,0.5), 0 0 12px rgba(255,170,0,0.2);
  animation: mjrpos-slide-in 0.25s ease-out;
  font-family: 'Inter', sans-serif;
  font-size: 12px;
}
.mjrpos-toast.closing {
  animation: mjrpos-slide-out 0.25s ease-in forwards;
}
.mjrpos-toast-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}
.mjrpos-toast-title {
  font-family: 'JetBrains Mono', monospace;
  font-size: 10px;
  color: #ffaa00;
  letter-spacing: 1.5px;
  text-transform: uppercase;
}
.mjrpos-toast-close {
  background: transparent;
  border: none;
  color: #7a8a9c;
  cursor: pointer;
  padding: 0 4px;
  font-size: 14px;
  line-height: 1;
}
.mjrpos-toast-close:hover { color: #fff; }
.mjrpos-toast-body {
  font-size: 12px;
  color: #c8d4e0;
  line-height: 1.4;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.mjrpos-toast-avatar {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  border: 1px solid rgba(255,255,255,0.15);
}
.mjrpos-toast-body b { color: #fff; }
.mjrpos-toast-preview {
  background: rgba(0,0,0,0.3);
  padding: 6px 8px;
  border-radius: 3px;
  font-size: 11px;
  color: #a8b8c8;
  font-style: italic;
  max-height: 60px;
  overflow: hidden;
  margin-bottom: 8px;
  border-left: 2px solid #2a3a52;
}
.mjrpos-toast-actions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}

@keyframes mjrpos-slide-in {
  from { transform: translateX(110%); opacity: 0; }
  to   { transform: translateX(0);    opacity: 1; }
}
@keyframes mjrpos-slide-out {
  from { transform: translateX(0);    opacity: 1; }
  to   { transform: translateX(110%); opacity: 0; }
}

/* ─── Responsive : sur petit écran, force position ─── */
@media (max-width: 600px) {
  .mjrpos-overlay.expanded { width: 90vw; max-width: 320px; }
  .mjrpos-toast { width: 88vw; max-width: 320px; }
}
    `;
    const style = document.createElement('style');
    style.id = 'mj-rpos-overlay-style';
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ═══════════════════════════════════════════════════════════════
  // RENDU
  // ═══════════════════════════════════════════════════════════════
  let rootEl = null;
  let toastStackEl = null;

  function ensureRoot() {
    if (rootEl) return rootEl;
    rootEl = document.createElement('div');
    rootEl.className = 'mjrpos-overlay';
    rootEl.id = 'mj-rpos-overlay';
    applyPosition();
    document.body.appendChild(rootEl);

    toastStackEl = document.createElement('div');
    toastStackEl.className = 'mjrpos-toast-stack';
    document.body.appendChild(toastStackEl);

    return rootEl;
  }

  function applyPosition() {
    if (!rootEl) return;
    const x = (State.x != null) ? State.x : 20;
    const y = (State.y != null) ? State.y : 20;
    rootEl.style.right = x + 'px';
    rootEl.style.bottom = y + 'px';
    rootEl.style.left = '';
    rootEl.style.top = '';
  }

  function totalUnread() {
    return State.mailUnread + State.chatUnread + State.aiDrafts + State.aiPending;
  }

  function render() {
    ensureRoot();
    rootEl.classList.toggle('expanded', !State.collapsed);
    rootEl.classList.toggle('collapsed', State.collapsed);

    if (State.collapsed) {
      const t = totalUnread();
      rootEl.innerHTML = `
        <div class="mjrpos-collapsed-icon">📡</div>
        <div class="mjrpos-collapsed-badge ${t > 0 ? 'show' : ''}">${t > 99 ? '99+' : t}</div>
      `;
      rootEl.onclick = (e) => {
        e.stopPropagation();
        State.collapsed = false;
        saveState();
        render();
      };
      return;
    }

    rootEl.onclick = null;
    const mailUrgency = State.mailUnread > 0 ? 'has-todo' : '';
    const chatUrgency = State.chatUnread > 0 ? 'has-todo' : '';
    const aiTotal = State.aiDrafts + State.aiPending;
    const aiUrgency = State.aiDrafts > 0 ? 'urgent' : (State.aiPending > 0 ? 'has-todo' : '');

    rootEl.innerHTML = `
      <div class="mjrpos-head" id="mjrpos-head">
        <div class="mjrpos-head-title">📡 RPOS MJ</div>
        <div class="mjrpos-head-actions">
          <button class="mjrpos-head-btn" id="mjrpos-collapse" title="Réduire">_</button>
        </div>
      </div>
      <div class="mjrpos-body">
        <div class="mjrpos-row ${mailUrgency}" data-action="mail">
          <div class="mjrpos-row-label">
            <span class="mjrpos-row-icon">📨</span>
            <span>Mail unread</span>
          </div>
          <div class="mjrpos-row-count">${State.mailUnread}</div>
        </div>

        <div class="mjrpos-row ${chatUrgency}" data-action="chat">
          <div class="mjrpos-row-label">
            <span class="mjrpos-row-icon">💬</span>
            <span>Chat unread</span>
          </div>
          <div class="mjrpos-row-count">${State.chatUnread}</div>
        </div>

        <div class="mjrpos-row ${aiUrgency}" data-action="ai">
          <div class="mjrpos-row-label">
            <span class="mjrpos-row-icon">🤖</span>
            <span>IA en attente</span>
          </div>
          <div class="mjrpos-row-count">${aiTotal}</div>
        </div>

        <div class="mjrpos-actions">
          <a class="mjrpos-btn mjrpos-btn-primary" href="/mj/rpos-direct.html?go=/mj/rpos.html" target="_blank" rel="noopener">
            ▶ OUVRIR CONSOLE RPOS
          </a>
        </div>

        <div class="mjrpos-status" id="mjrpos-status">
          <span class="dot"></span> Connecté
        </div>
      </div>
    `;

    // Drag
    const head = document.getElementById('mjrpos-head');
    if (head) bindDrag(head);

    // Collapse
    const collapseBtn = document.getElementById('mjrpos-collapse');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        State.collapsed = true;
        saveState();
        render();
      });
    }

    // Row clicks → ouvrir console MJ sur le bon onglet (via auto-login bridge)
    rootEl.querySelectorAll('.mjrpos-row').forEach(r => {
      r.addEventListener('click', () => {
        const action = r.dataset.action;
        let mjUrl = '/mj/rpos.html';
        if (action === 'ai') mjUrl += '#ai';
        else if (action === 'chat') mjUrl += '#chat';
        else if (action === 'mail') mjUrl += '#mail';
        const bridgeUrl = '/mj/rpos-direct.html?go=' + encodeURIComponent(mjUrl);
        window.open(bridgeUrl, '_blank', 'noopener');
      });
      r.style.cursor = 'pointer';
    });
  }

  function setStatus(connected) {
    const el = document.getElementById('mjrpos-status');
    if (!el) return;
    el.classList.toggle('disconnected', !connected);
    el.innerHTML = connected
      ? '<span class="dot"></span> Connecté'
      : '<span class="dot"></span> Reconnexion…';
  }

  // ═══════════════════════════════════════════════════════════════
  // DRAG & DROP
  // ═══════════════════════════════════════════════════════════════
  function bindDrag(handle) {
    let startX, startY, startRight, startBottom, dragging = false;

    const onMouseDown = (e) => {
      if (e.target.closest('.mjrpos-head-btn')) return; // ignore drag sur boutons
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = rootEl.getBoundingClientRect();
      startRight = window.innerWidth - rect.right;
      startBottom = window.innerHeight - rect.bottom;
      e.preventDefault();
    };

    const onMouseMove = (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      State.x = Math.max(0, Math.min(window.innerWidth - 60, startRight - dx));
      State.y = Math.max(0, Math.min(window.innerHeight - 60, startBottom - dy));
      applyPosition();
    };

    const onMouseUp = () => {
      if (dragging) {
        dragging = false;
        saveState();
      }
    };

    handle.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  // ═══════════════════════════════════════════════════════════════
  // API REST + LONG-POLLING
  // ═══════════════════════════════════════════════════════════════
  async function apiCall(path) {
    const res = await fetch(path, {
      headers: { 'X-RPOS-Token': MJ_TOKEN },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  async function refreshAllCounts() {
    try {
      const [mailData, chatData, draftsData, pendingData] = await Promise.all([
        apiCall('/rpos/mail/inbox').catch(() => null),
        apiCall('/rpos/chat/threads').catch(() => null),
        apiCall('/rpos/mj/npc/drafts').catch(() => null),
        apiCall('/rpos/mj/npc/pending').catch(() => null),
      ]);

      // Mail MJ : tout est unread (le MJ supervise)
      if (mailData) {
        State.mailUnread = (mailData.messages || []).filter(m => {
          const reads = m.read_by || [];
          return !reads.includes('mj');
        }).length;
      }

      // Chat unread MJ
      if (chatData) {
        State.chatUnread = (chatData.threads || []).reduce(
          (acc, t) => acc + (t.unread || 0), 0
        );
      }

      // Drafts IA + auto-replies pending
      if (draftsData) {
        const newDrafts = draftsData.drafts || [];
        // Détecter les drafts nouveaux pour toast
        for (const d of newDrafts) {
          if (!State.lastSeenDraftIds.has(d.id)) {
            // Toast uniquement si on a déjà initialisé (sinon toast à chaque
            // refresh page, ennuyeux)
            if (State.lastSeenDraftIds.size > 0) {
              showDraftToast(d);
            }
            State.lastSeenDraftIds.add(d.id);
          }
        }
        // Purge les IDs disparus
        const currentIds = new Set(newDrafts.map(d => d.id));
        for (const id of Array.from(State.lastSeenDraftIds)) {
          if (!currentIds.has(id)) State.lastSeenDraftIds.delete(id);
        }
        State.aiDrafts = newDrafts.length;
      }
      if (pendingData) {
        State.aiPending = (pendingData.pending || []).length;
      }

      render();
      setStatus(true);
    } catch (e) {
      setStatus(false);
    }
  }

  // Long-polling unifié sur le canal chat (qui est notifié pour drafts/pending)
  // ET sur mail. On a 2 long-polls parallèles.
  async function longPollChannel(channel) {
    let lastSince = Date.now();
    while (true) {
      try {
        const url = '/rpos/poll/' + channel + '?long=1&since=' + lastSince;
        const res = await fetch(url, {
          headers: { 'X-RPOS-Token': MJ_TOKEN },
          cache: 'no-store',
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data && typeof data.now === 'number') {
            lastSince = data.now;
          } else {
            lastSince = Date.now();
          }
          await refreshAllCounts();
        } else {
          setStatus(false);
        }
      } catch (e) {
        setStatus(false);
      }
      // Petit délai avant de relancer (évite tight loop si serveur down)
      await new Promise(r => setTimeout(r, POLL_RECONNECT_MS));
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // TOAST POPUP
  // ═══════════════════════════════════════════════════════════════
  function showDraftToast(draft) {
    if (!toastStackEl) return;
    const target = draft.channel === 'chat'
      ? (draft.thread_members || []).map(m => escapeHtml(m.display)).filter(d => d !== draft.persona.name).join(', ')
      : (draft.original_mail ? escapeHtml(draft.original_mail.subject || '(mail)') : '(mail)');

    const preview = escapeHtml((draft.body || '').slice(0, 140)) +
      ((draft.body || '').length > 140 ? '…' : '');

    const toast = document.createElement('div');
    toast.className = 'mjrpos-toast';
    const portraitHtml = draft.persona.portrait
      ? `<img class="mjrpos-toast-avatar" src="${escapeHtml(draft.persona.portrait)}" alt="">`
      : '';
    toast.innerHTML = `
      <div class="mjrpos-toast-head">
        <div class="mjrpos-toast-title">🤖 Brouillon IA · ${draft.channel.toUpperCase()}</div>
        <button class="mjrpos-toast-close" title="Fermer">×</button>
      </div>
      <div class="mjrpos-toast-body">
        ${portraitHtml}
        <b>${escapeHtml(draft.persona.name)}</b> → ${target}
      </div>
      <div class="mjrpos-toast-preview">${preview}</div>
      <div class="mjrpos-toast-actions">
        <a class="mjrpos-btn" href="/mj/rpos-direct.html?go=%2Fmj%2Frpos.html%23ai" target="_blank" rel="noopener">VOIR</a>
        <button class="mjrpos-btn mjrpos-btn-primary" data-approve="${escapeHtml(draft.id)}">▶ APPROUVER</button>
      </div>
    `;
    toastStackEl.appendChild(toast);

    // Fermer
    const closeBtn = toast.querySelector('.mjrpos-toast-close');
    closeBtn.addEventListener('click', () => dismissToast(toast));

    // Approuver direct
    const approveBtn = toast.querySelector('[data-approve]');
    approveBtn.addEventListener('click', async () => {
      approveBtn.disabled = true;
      approveBtn.textContent = '...';
      try {
        const res = await fetch('/rpos/mj/npc/drafts/' + encodeURIComponent(draft.id) + '/approve', {
          method: 'POST',
          headers: { 'X-RPOS-Token': MJ_TOKEN, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (data && data.ok) {
          approveBtn.textContent = '✓ ENVOYÉ';
          setTimeout(() => dismissToast(toast), 1200);
          await refreshAllCounts();
        } else {
          approveBtn.textContent = '✗ ERREUR';
          approveBtn.disabled = false;
        }
      } catch (e) {
        approveBtn.textContent = '✗ ERREUR';
        approveBtn.disabled = false;
      }
    });

    // Auto-dismiss
    setTimeout(() => dismissToast(toast), TOAST_DURATION_MS);
  }

  function dismissToast(toast) {
    if (!toast || !toast.parentNode) return;
    toast.classList.add('closing');
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 250);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // ═══════════════════════════════════════════════════════════════
  // BOOTSTRAP
  // ═══════════════════════════════════════════════════════════════
  function boot() {
    loadState();
    injectStyles();
    ensureRoot();
    render();
    refreshAllCounts();

    // Long-polling (2 canaux parallèles)
    longPollChannel('chat');
    longPollChannel('mail');

    // Refresh quand on revient sur l'onglet
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshAllCounts();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
