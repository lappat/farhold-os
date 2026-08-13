/* ============================================================
   RPOS — rpos-mj-chat.js (Phase 3.D)
   ------------------------------------------------------------
   Additif à mj/rpos.html. Injecte au runtime :
   - Un nouvel onglet "Chat" dans la console MJ
   - Vue d'ensemble : tous les threads (PJ↔PJ + PJ↔PNJ)
   - Composer pour créer un thread PNJ→PJ(s)
   - Impersonation : MJ envoie un message en tant que PNJ
   
   Approche : on cherche un container existant pour les onglets MJ
   (sélecteurs multiples en fallback) et on greffe notre UI.
   Si le container reste introuvable, on injecte un panel flottant
   plutôt que de casser quoi que ce soit.
   
   Pour activer : ajouter une ligne dans mj/rpos.html :
     <script src="../rpos/js/rpos-mj-chat.js?v=20260601"></script>
   ============================================================ */

(function () {
  'use strict';

  if (!window.RPOS) {
    console.warn('[rpos-mj-chat] core absent');
    return;
  }
  const Core = window.RPOS;

  // PNJ courants pour le menu rapide impersonation — configurable via
  // window.FarholdConfig.npcPresets (voir farhold-rpos-config.example.html).
  // Optionnel : sans config, la liste est vide et le menu reste utilisable
  // en saisie libre.
  const NPC_PRESETS = (window.FarholdConfig && window.FarholdConfig.npcPresets) || [];

  // PJ ciblables pour le chat/impersonation MJ — dérivé du roster partagé.
  const PJ_TARGETS = Object.keys((window.FarholdConfig && window.FarholdConfig.pjRoster) || {})
    .filter(id => id !== 'mj')
    .map(id => ({ id: id, display: window.FarholdConfig.pjRoster[id].name }));

  const State = {
    threads: [],
    activeThread: null,
    messagesByThread: {},
    version: 0,
    pollAbort: null
  };

  // ============================================================
  // Insertion UI
  // ============================================================

  function _findHostContainer() {
    // Stratégie de localisation :
    //   1. élément avec data-mj-tabs / id contenant "tab"
    //   2. main / .console / .mj-console
    //   3. body en dernier recours
    const candidates = [
      '[data-mj-tabs]', '#mj-tabs', '.mj-tabs',
      '#mj-content', '.mj-content',
      '#mj-console', '.mj-console',
      'main', 'body'
    ];
    for (const sel of candidates) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return document.body;
  }

  function _injectPanel() {
    if (document.getElementById('rposmj-chat-panel')) return; // déjà injecté

    const host = _findHostContainer();
    const panel = document.createElement('section');
    panel.id = 'rposmj-chat-panel';
    panel.className = 'rposmj-chat-panel';
    panel.innerHTML = `
      <header class="rposmj-chat-head">
        <h2>🛰️ Chat — Vue MJ</h2>
        <div class="rposmj-chat-head-actions">
          <button class="rposmj-btn" id="rposmj-chat-new">+ Thread PNJ→PJ</button>
          <button class="rposmj-btn-ghost" id="rposmj-chat-refresh">↻ Rafraîchir</button>
        </div>
      </header>
      <div class="rposmj-chat-body">
        <div class="rposmj-chat-threads" id="rposmj-chat-threads">
          <div class="rposmj-empty">Chargement…</div>
        </div>
        <div class="rposmj-chat-detail" id="rposmj-chat-detail">
          <div class="rposmj-empty">Sélectionne un thread pour l'observer ou intervenir.</div>
        </div>
      </div>

      <!-- Modal création thread PNJ -->
      <div class="rposmj-modal" id="rposmj-modal-new" hidden>
        <div class="rposmj-modal-card">
          <h3>Créer un thread PNJ → PJ(s)</h3>
          <label class="rposmj-field">
            <span>PNJ expéditeur</span>
            <select id="rposmj-modal-npc"></select>
          </label>
          <label class="rposmj-field">
            <span>Destinataires PJ</span>
            <div class="rposmj-checks" id="rposmj-modal-pj"></div>
          </label>
          <label class="rposmj-field">
            <span>Sujet (optionnel)</span>
            <input type="text" id="rposmj-modal-title" placeholder="ex: Contact discret">
          </label>
          <div class="rposmj-modal-actions">
            <button class="rposmj-btn-ghost" id="rposmj-modal-cancel">Annuler</button>
            <button class="rposmj-btn" id="rposmj-modal-create">Créer</button>
          </div>
        </div>
      </div>
    `;
    host.appendChild(panel);

    // Styles inline (pour ne pas dépendre d'un CSS externe — additif strict)
    _injectStyles();

    document.getElementById('rposmj-chat-new').addEventListener('click', _openNewThreadModal);
    document.getElementById('rposmj-chat-refresh').addEventListener('click', _refreshThreads);
    document.getElementById('rposmj-modal-cancel').addEventListener('click', _closeNewThreadModal);
    document.getElementById('rposmj-modal-create').addEventListener('click', _submitNewThread);
  }

  function _injectStyles() {
    if (document.getElementById('rposmj-chat-styles')) return;
    const css = `
      .rposmj-chat-panel {
        margin: 24px 0;
        background: #121a26;
        border: 1px solid #2a3a52;
        border-radius: 4px;
        color: #c8d4e0;
        font-family: 'Inter', system-ui, sans-serif;
      }
      .rposmj-chat-head {
        display: flex; justify-content: space-between; align-items: center;
        padding: 12px 18px; border-bottom: 1px solid #2a3a52;
        background: #0a1018;
      }
      .rposmj-chat-head h2 {
        margin: 0; font-size: 13px; letter-spacing: 2px;
        color: #ffaa00; text-transform: uppercase;
        font-family: 'JetBrains Mono', monospace;
      }
      .rposmj-chat-head-actions { display: flex; gap: 8px; }
      .rposmj-btn, .rposmj-btn-ghost {
        font-family: 'JetBrains Mono', monospace; font-size: 11px;
        letter-spacing: 1px; text-transform: uppercase; padding: 6px 12px;
        border-radius: 3px; cursor: pointer; border: 1px solid;
      }
      .rposmj-btn { background: #ffaa00; color: #000; border-color: #ffaa00; }
      .rposmj-btn:hover { background: #ffc340; }
      .rposmj-btn-ghost { background: transparent; color: #c8d4e0; border-color: #3a5070; }
      .rposmj-btn-ghost:hover { color: #fff; border-color: #00c8ff; }

      .rposmj-chat-body { display: grid; grid-template-columns: 340px 1fr; min-height: 360px; }
      .rposmj-chat-threads { border-right: 1px solid #2a3a52; overflow-y: auto; max-height: 520px; }
      .rposmj-chat-detail { padding: 16px; overflow-y: auto; max-height: 520px; }

      .rposmj-thread-card {
        padding: 10px 14px; border-bottom: 1px solid rgba(42,58,82,0.5);
        cursor: pointer; transition: background 0.12s;
      }
      .rposmj-thread-card:hover { background: #1a2532; }
      .rposmj-thread-card.is-active { background: #1a2532; border-left: 3px solid #00c8ff; padding-left: 11px; }
      .rposmj-thread-row1 { display: flex; justify-content: space-between; font-size: 12px; }
      .rposmj-thread-row1 .who { font-weight: 600; color: #c8d4e0; }
      .rposmj-thread-row1 .time { color: #7a8a9c; font-family: monospace; font-size: 10px; }
      .rposmj-thread-row2 {
        font-size: 11px; color: #7a8a9c; margin-top: 4px;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .rposmj-thread-kind {
        display: inline-block; font-size: 9px; padding: 1px 5px; border-radius: 2px;
        margin-right: 4px; letter-spacing: 1px; font-family: monospace;
      }
      .rposmj-thread-kind.npc { background: rgba(192,128,255,0.15); color: #c080ff; border: 1px solid rgba(192,128,255,0.4); }
      .rposmj-thread-kind.pj  { background: rgba(0,200,255,0.12); color: #00c8ff; border: 1px solid rgba(0,200,255,0.35); }

      .rposmj-empty { padding: 24px; color: #7a8a9c; text-align: center; font-size: 13px; }

      .rposmj-detail-head {
        font-family: monospace; font-size: 12px; color: #ffaa00;
        letter-spacing: 1px; margin-bottom: 12px;
        padding-bottom: 8px; border-bottom: 1px solid #2a3a52;
      }
      .rposmj-msg-list { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; max-height: 320px; overflow-y: auto; }
      .rposmj-msg {
        padding: 6px 10px; background: #0a1018; border-left: 2px solid #2a3a52;
        font-size: 13px; line-height: 1.4;
      }
      .rposmj-msg.npc { border-left-color: #c080ff; }
      .rposmj-msg.pj  { border-left-color: #00c8ff; }
      .rposmj-msg-meta { font-size: 10px; color: #7a8a9c; margin-bottom: 2px; font-family: monospace; }
      .rposmj-msg-meta b { color: #c8d4e0; }

      .rposmj-imp {
        background: #0a1018; border: 1px solid #2a3a52; border-radius: 4px;
        padding: 12px;
      }
      .rposmj-imp h4 { margin: 0 0 10px 0; font-size: 11px; color: #ffaa00; letter-spacing: 1.5px; font-family: monospace; }
      .rposmj-imp label { display: block; font-size: 11px; color: #7a8a9c; margin-bottom: 4px; }
      .rposmj-imp select, .rposmj-imp textarea {
        width: 100%; background: #121a26; color: #c8d4e0; border: 1px solid #2a3a52;
        border-radius: 3px; padding: 8px; font-family: inherit; font-size: 13px;
      }
      .rposmj-imp textarea { resize: vertical; min-height: 70px; }
      .rposmj-imp .row { margin-bottom: 10px; }
      .rposmj-imp .actions { text-align: right; }

      .rposmj-modal {
        position: fixed; inset: 0; background: rgba(0,0,0,0.7);
        display: flex; align-items: center; justify-content: center;
        z-index: 9999; padding: 20px;
      }
      .rposmj-modal[hidden] { display: none; }
      .rposmj-modal-card {
        background: #121a26; border: 1px solid #3a5070; border-radius: 6px;
        padding: 22px 24px; max-width: 460px; width: 100%;
      }
      .rposmj-modal-card h3 {
        margin: 0 0 12px 0; color: #ffaa00; font-family: monospace;
        letter-spacing: 2px; font-size: 14px; text-transform: uppercase;
      }
      .rposmj-field { display: block; margin-bottom: 14px; }
      .rposmj-field > span { display: block; font-size: 11px; color: #7a8a9c; margin-bottom: 5px; letter-spacing: 1px; text-transform: uppercase; }
      .rposmj-field select, .rposmj-field input {
        width: 100%; background: #0a1018; color: #c8d4e0; border: 1px solid #2a3a52;
        border-radius: 3px; padding: 8px; font-family: inherit; font-size: 13px;
      }
      .rposmj-checks { display: flex; flex-direction: column; gap: 4px; }
      .rposmj-checks label {
        display: flex; align-items: center; gap: 8px;
        padding: 6px 10px; background: #0a1018; border: 1px solid #2a3a52;
        border-radius: 3px; cursor: pointer; font-size: 13px;
      }
      .rposmj-checks label:hover { border-color: #00c8ff; }
      .rposmj-checks input { accent-color: #00c8ff; }
      .rposmj-modal-actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 8px; }

      @media (max-width: 760px) {
        .rposmj-chat-body { grid-template-columns: 1fr; }
        .rposmj-chat-threads { max-height: 240px; border-right: none; border-bottom: 1px solid #2a3a52; }
      }
    `;
    const style = document.createElement('style');
    style.id = 'rposmj-chat-styles';
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ============================================================
  // Rendu
  // ============================================================

  function _renderThreads() {
    const wrap = document.getElementById('rposmj-chat-threads');
    if (!wrap) return;
    if (!State.threads.length) {
      wrap.innerHTML = '<div class="rposmj-empty">Aucun thread.<br>Crée-en un avec le bouton ci-dessus.</div>';
      return;
    }
    const html = State.threads.map(t => {
      const others = (t.display_members || []).map(d => _esc(d.display)).join(', ');
      const isActive = t.id === State.activeThread ? ' is-active' : '';
      const kindBadge = `<span class="rposmj-thread-kind ${t.kind}">${t.kind === 'npc' ? 'PNJ' : 'PJ'}</span>`;
      const time = t.last_ts ? _shortTime(t.last_ts) : '';
      const preview = t.last_preview ? _esc(t.last_preview) : '<i>—</i>';
      return `
        <div class="rposmj-thread-card${isActive}" data-thread="${_attr(t.id)}">
          <div class="rposmj-thread-row1">
            <span class="who">${kindBadge}${others}</span>
            <span class="time">${time}</span>
          </div>
          <div class="rposmj-thread-row2">${preview} <span style="color:#3a5070">· ${t.msg_count || 0} msg</span></div>
        </div>
      `;
    }).join('');
    wrap.innerHTML = html;
    wrap.querySelectorAll('.rposmj-thread-card').forEach(el => {
      el.addEventListener('click', () => _openThread(el.getAttribute('data-thread')));
    });
  }

  function _renderDetail() {
    const wrap = document.getElementById('rposmj-chat-detail');
    if (!wrap) return;
    if (!State.activeThread) {
      wrap.innerHTML = '<div class="rposmj-empty">Sélectionne un thread pour l\'observer ou intervenir.</div>';
      return;
    }
    const t = State.threads.find(x => x.id === State.activeThread);
    if (!t) { wrap.innerHTML = '<div class="rposmj-empty">Thread introuvable.</div>'; return; }
    const bucket = State.messagesByThread[t.id] || { msgs: [] };

    const msgsHtml = bucket.msgs.length
      ? bucket.msgs.map(m => `
          <div class="rposmj-msg ${m.kind || 'pj'}">
            <div class="rposmj-msg-meta"><b>${_esc(m.from_display)}</b> · ${_esc(_fullTime(m.ts))}</div>
            <div>${_esc(m.body).replace(/\n/g,'<br>')}</div>
          </div>
        `).join('')
      : '<div class="rposmj-empty" style="padding:12px">Pas encore de messages.</div>';

    // Pré-sélectionner un PNJ pour l'impersonation s'il y en a un dans le thread
    let suggestedNpcId = '';
    if (t.kind === 'npc') {
      const npcMember = (t.display_members || []).find(d => /^npc:/.test(d.id));
      if (npcMember) {
        const idPart = npcMember.id.replace(/^npc:/, '');
        const found = NPC_PRESETS.find(p => p.id === idPart);
        if (found) suggestedNpcId = found.id;
      }
    }

    const npcOpts = NPC_PRESETS.map(p =>
      `<option value="${_attr(p.id)}" data-display="${_attr(p.display)}"${suggestedNpcId === p.id ? ' selected' : ''}>${_esc(p.display)}</option>`
    ).join('');

    const others = (t.display_members || []).map(d => _esc(d.display)).join(', ');

    wrap.innerHTML = `
      <div class="rposmj-detail-head">▸ ${others}</div>
      <div class="rposmj-msg-list" id="rposmj-msglist">${msgsHtml}</div>

      <div class="rposmj-imp">
        <h4>✎ Intervenir en tant que PNJ</h4>
        <div class="row">
          <label>PNJ expéditeur</label>
          <select id="rposmj-imp-npc">${npcOpts}</select>
        </div>
        <div class="row">
          <label>Message</label>
          <textarea id="rposmj-imp-body" placeholder="Tape ici le message du PNJ…"></textarea>
        </div>
        <div class="actions">
          <button class="rposmj-btn" id="rposmj-imp-send">Envoyer comme PNJ</button>
        </div>
      </div>
    `;

    // scroll bottom
    const ml = document.getElementById('rposmj-msglist');
    if (ml) ml.scrollTop = ml.scrollHeight;

    document.getElementById('rposmj-imp-send').addEventListener('click', _sendImpersonate);
  }

  // ============================================================
  // Actions
  // ============================================================

  function _refreshThreads() {
    return Core.fetchJSON('/rpos/mj/chat/all').then(res => {
      if (!res || !res.ok) return;
      State.threads = res.threads || [];
      State.version = res.version || 0;
      _renderThreads();
      if (State.activeThread && !State.threads.find(t => t.id === State.activeThread)) {
        State.activeThread = null;
      }
      _renderDetail();
    }).catch(err => console.warn('[rpos-mj-chat] refresh failed', err));
  }

  function _openThread(threadId) {
    State.activeThread = threadId;
    _renderThreads();
    _renderDetail();
    Core.fetchJSON(`/rpos/chat/${encodeURIComponent(threadId)}/msgs?since=0`).then(res => {
      if (!res || !res.ok) return;
      if (threadId !== State.activeThread) return;
      State.messagesByThread[threadId] = {
        msgs: res.messages || [],
        lastTs: (res.messages || []).reduce((a, m) => Math.max(a, m.ts), 0)
      };
      _renderDetail();
    });
  }

  function _sendImpersonate() {
    if (!State.activeThread) return;
    const npcSel = document.getElementById('rposmj-imp-npc');
    const opt = npcSel.options[npcSel.selectedIndex];
    const npc = {
      id: opt.value,
      display: opt.getAttribute('data-display') || opt.textContent
    };
    const body = (document.getElementById('rposmj-imp-body').value || '').trim();
    if (!body) { alert('Message vide.'); return; }

    Core.fetchJSON('/rpos/mj/chat/impersonate', {
      method: 'POST',
      body: { thread: State.activeThread, npc, body }
    }).then(res => {
      if (!res || !res.ok) { alert('Échec : ' + (res && res.error ? res.error : '?')); return; }
      document.getElementById('rposmj-imp-body').value = '';
      // Recharger ce thread
      Core.fetchJSON(`/rpos/chat/${encodeURIComponent(State.activeThread)}/msgs?since=0`).then(r2 => {
        if (r2 && r2.ok) {
          State.messagesByThread[State.activeThread] = {
            msgs: r2.messages || [],
            lastTs: (r2.messages || []).reduce((a, m) => Math.max(a, m.ts), 0)
          };
          _renderDetail();
        }
      });
      _refreshThreads();
    }).catch(err => alert('Erreur réseau'));
  }

  // ---------- Modal nouveau thread ----------
  function _openNewThreadModal() {
    const sel = document.getElementById('rposmj-modal-npc');
    sel.innerHTML = NPC_PRESETS.map(p =>
      `<option value="${_attr(p.id)}" data-display="${_attr(p.display)}">${_esc(p.display)}</option>`).join('');
    const pj = document.getElementById('rposmj-modal-pj');
    pj.innerHTML = PJ_TARGETS.map(p =>
      `<label><input type="checkbox" value="${_attr(p.id)}" data-display="${_attr(p.display)}"> ${_esc(p.display)}</label>`).join('');
    document.getElementById('rposmj-modal-title').value = '';
    document.getElementById('rposmj-modal-new').hidden = false;
  }

  function _closeNewThreadModal() {
    document.getElementById('rposmj-modal-new').hidden = true;
  }

  function _submitNewThread() {
    const sel = document.getElementById('rposmj-modal-npc');
    const opt = sel.options[sel.selectedIndex];
    const npc = { id: opt.value, display: opt.getAttribute('data-display') };
    const checks = document.querySelectorAll('#rposmj-modal-pj input[type=checkbox]:checked');
    if (!checks.length) { alert('Choisis au moins un PJ.'); return; }
    const recipients = Array.from(checks).map(c => c.value);
    const title = (document.getElementById('rposmj-modal-title').value || '').trim() || null;

    Core.fetchJSON('/rpos/mj/chat/create-npc-thread', {
      method: 'POST',
      body: { npc, recipients, title }
    }).then(res => {
      if (!res || !res.ok) { alert('Échec : ' + (res && res.error ? res.error : '?')); return; }
      _closeNewThreadModal();
      _refreshThreads().then(() => _openThread(res.thread.id));
    }).catch(err => alert('Erreur réseau'));
  }

  // ---------- Polling léger pour la console MJ ----------
  function _startPoll() {
    if (State.pollAbort) { try { State.pollAbort.abort(); } catch (e) {} }
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    State.pollAbort = ctrl;
    const url = '/rpos/poll/chat?long=1&since=' + encodeURIComponent(State.version);
    Core.fetchJSON(url, { signal: ctrl ? ctrl.signal : undefined, timeoutMs: 35000 })
      .then(res => {
        if (res && res.ok && res.version && res.version !== State.version) {
          _refreshThreads().then(() => {
            // Si un thread est actif, recharger ses messages aussi
            if (State.activeThread) {
              Core.fetchJSON(`/rpos/chat/${encodeURIComponent(State.activeThread)}/msgs?since=0`).then(r2 => {
                if (r2 && r2.ok) {
                  State.messagesByThread[State.activeThread] = {
                    msgs: r2.messages || [],
                    lastTs: (r2.messages || []).reduce((a, m) => Math.max(a, m.ts), 0)
                  };
                  _renderDetail();
                }
              });
            }
          });
        }
      })
      .catch(() => {})
      .finally(() => setTimeout(_startPoll, 500));
  }

  // ============================================================
  // Utils
  // ============================================================

  function _esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function _attr(s) { return _esc(s); }
  function _shortTime(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
  }
  function _fullTime(ts) {
    const d = new Date(ts);
    return d.toLocaleString('fr-CA', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' });
  }

  // ============================================================
  // Bootstrap
  // ============================================================
  function _boot() {
    if (typeof Core.requireSession !== 'function') return;
    Core.requireSession().then(function (user) {
      if (!user || !user.is_mj) {
        console.warn('[rpos-mj-chat] non-MJ — patch désactivé');
        return;
      }
      _injectPanel();
      _refreshThreads();
      _startPoll();
    }).catch(() => {});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _boot);
  } else {
    _boot();
  }
})();
