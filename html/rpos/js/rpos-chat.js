/* ═══════════════════════════════════════════════════════════
   RPOS — Chat PJ (Phase 3)
   Pattern aligné sur les apps RPOS existantes :
   - RPOS.init() pour vérifier auth
   - RPOS.api() pour appels API
   - RPOS.subscribe('chat', ...) pour long-polling temps réel
   - RPOS.toast, RPOS.escapeHtml, RPOS.fmtTime, RPOS.$, RPOS.$$
   ═══════════════════════════════════════════════════════════ */

(function() {
  'use strict';

  if (!RPOS.init()) return;

  const root = document.getElementById('root');
  const s = RPOS.session;

  // ─────────────────────────────────────────────────────
  // État
  // ─────────────────────────────────────────────────────
  let threads = [];
  let activeThread = null;
  let messages = [];
  let typingNames = [];
  let composeMode = 'list'; // 'list' | 'new'
  let composeRecipients = [];
  let npcRecipientsCache = []; // [{id, name, email, portrait}] — PNJ découverts + contactables
  let typingActive = false;
  let typingTimer = null;
  let typingDebounce = null;

  // Même logique que rpos-mail.js : croise l'annuaire PNJ avec le flag
  // "découvert" géré côté MJ dans pnj.html. Défensif si farhold-mission.js
  // n'est pas chargé — le chat PJ↔PJ continue de fonctionner normalement.
  async function loadNpcRecipients() {
    try {
      const dirResp = await RPOS.api('/rpos/npc-directory');
      const directory = (dirResp && dirResp.npcs) || [];
      if (!directory.length || typeof FarholdMission === 'undefined') { npcRecipientsCache = []; return; }

      if (!FarholdMission.isInitialized()) await FarholdMission.init();
      const fileData = FarholdMission.getMissionData();
      const pnjList = (fileData && fileData.MISSION_DATA && fileData.MISSION_DATA.pnj) || [];

      const pnjState = await new Promise((resolve) => {
        FarholdSync.load(FarholdMission.getCampagneKey('pnj_v1'), (s) => resolve(s || {}));
      });
      const decouvert = pnjState.decouvert || {};

      npcRecipientsCache = pnjList
        .filter(p => decouvert[p.id] === true)
        .map(p => directory.find(d => d.name === p.nom))
        .filter(Boolean);
    } catch (e) {
      console.warn('loadNpcRecipients failed', e);
      npcRecipientsCache = [];
    }
  }

  const TYPING_LOCAL_TTL_MS = 3000;
  const TYPING_DEBOUNCE_MS  = 350;

  // ─────────────────────────────────────────────────────
  // Données
  // ─────────────────────────────────────────────────────
  async function loadThreads() {
    try {
      const data = await RPOS.api('/rpos/chat/threads');
      threads = data.threads || [];
      // Notif onglet : total unread chat (le mail sera additionné si on est dans desktop)
      // Sur chat.html on n'a que le chat, donc on push directement
      if (window.RPOSTabNotify) {
        const total = threads.reduce((acc, t) => acc + (t.unread || 0), 0);
        window.RPOSTabNotify.setUnread(total);
      }
    } catch (e) { console.warn('threads load', e); }
  }

  async function loadMessages(threadId) {
    try {
      const data = await RPOS.api('/rpos/chat/' + encodeURIComponent(threadId) + '/msgs?since=0');
      messages = data.messages || [];
      typingNames = (data.typing || []).map(t => t.display);
    } catch (e) { console.warn('msgs load', e); messages = []; typingNames = []; }
  }

  async function markRead(threadId) {
    try { await RPOS.api('/rpos/chat/' + encodeURIComponent(threadId) + '/read', { method: 'POST' }); }
    catch (e) { /* silent */ }
  }

  // ─────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────
  function appbarHTML() {
    return `
      <div class="rpos-appbar">
        <a href="desktop.html" class="rpos-appbar-back" title="Retour">←</a>
        <div class="rpos-appbar-title">💬 CHAT</div>
      </div>
    `;
  }

  function render() {
    if (composeMode === 'new') return renderNewThread();
    if (activeThread) return renderActiveThread();
    return renderThreadList();
  }

  function renderThreadList() {
    const itemsHTML = threads.length
      ? threads.map(t => {
          const others = (t.display_members || [])
            .filter(d => d.id !== s.pj_id)
            .map(d => RPOS.escapeHtml(d.display))
            .join(', ') || RPOS.escapeHtml(t.title || 'Thread');
          const kindBadge = t.kind === 'npc'
            ? '<span class="rposchat-kind npc">PNJ</span>' : '';
          const time = t.last_ts ? RPOS.fmtTime(t.last_ts) : '';
          const preview = t.last_preview ? RPOS.escapeHtml(t.last_preview) : '<i>(aucun message)</i>';
          const badge = t.unread > 0
            ? '<span class="rposchat-unread">' + (t.unread > 99 ? '99+' : t.unread) + '</span>'
            : '';
          return `
            <div class="rposchat-thread-card" data-thread="${RPOS.escapeHtml(t.id)}">
              <div class="rposchat-thread-row1">
                <span class="rposchat-thread-name">${kindBadge}${others}</span>
                <span class="rposchat-thread-time">${time}</span>
              </div>
              <div class="rposchat-thread-row2">
                <span class="rposchat-thread-preview">${preview}</span>
                ${badge}
              </div>
            </div>
          `;
        }).join('')
      : `<div class="rposchat-empty">Aucune conversation.<br><br>Clique sur <b>+ Nouvelle conversation</b> pour démarrer.</div>`;

    root.innerHTML = appbarHTML() + `
      <div class="rposchat-page">
        <div class="rposchat-header">
          <button class="rpos-btn rpos-btn-primary" id="chat-new">+ NOUVELLE CONVERSATION</button>
        </div>
        <div class="rposchat-threads">${itemsHTML}</div>
      </div>
    `;

    RPOS.$('#chat-new').addEventListener('click', () => {
      composeMode = 'new';
      composeRecipients = [];
      render();
    });
    RPOS.$$('.rposchat-thread-card').forEach(el => {
      el.addEventListener('click', async () => {
        activeThread = el.dataset.thread;
        await loadMessages(activeThread);
        await markRead(activeThread);
        render();
      });
    });
  }

  function renderActiveThread() {
    const t = threads.find(x => x.id === activeThread);
    if (!t) {
      activeThread = null;
      return render();
    }

    const others = (t.display_members || [])
      .filter(d => d.id !== s.pj_id)
      .map(d => RPOS.escapeHtml(d.display))
      .join(', ') || RPOS.escapeHtml(t.title || 'Thread');

    let lastDay = null;
    let lastFrom = null;
    const msgsHTML = messages.length
      ? messages.map(m => {
          const mine = (m.from_id === s.pj_id);
          const day = dayKey(m.timestamp);
          let chunks = '';
          if (day !== lastDay) {
            chunks += '<div class="rposchat-day">' + RPOS.escapeHtml(dayLabel(m.timestamp)) + '</div>';
            lastDay = day;
            lastFrom = null;
          }
          const showFrom = !mine && (m.from !== lastFrom);
          lastFrom = m.from;
          const kindClass = m.kind === 'npc' ? ' npc' : '';
          chunks += `
            <div class="rposchat-msg ${mine ? 'mine' : 'other'}${kindClass}">
              ${showFrom ? '<div class="rposchat-msg-from">' + RPOS.escapeHtml(m.from_display) + '</div>' : ''}
              <div class="rposchat-msg-body">${formatBody(m.body)}</div>
              <div class="rposchat-msg-time">${RPOS.fmtTime(m.timestamp)}</div>
            </div>
          `;
          return chunks;
        }).join('')
      : '<div class="rposchat-empty">Aucun message.<br>Brise la glace !</div>';

    const typingHTML = typingNames.length
      ? `<div class="rposchat-typing">
           <span class="rposchat-typing-dots"><i></i><i></i><i></i></span>
           ${RPOS.escapeHtml(typingNames.join(', '))} ${typingNames.length > 1 ? 'écrivent' : 'écrit'}…
         </div>` : '';

    root.innerHTML = appbarHTML() + `
      <div class="rposchat-active">
        <header class="rposchat-active-head">
          <button class="rposchat-back" id="chat-back" title="Retour">←</button>
          <div class="rposchat-active-title">${others}</div>
          ${t.kind === 'npc' ? '<span class="rposchat-kind npc">PNJ</span>' : ''}
        </header>
        <div class="rposchat-msgs" id="chat-msgs">${msgsHTML}</div>
        ${typingHTML}
        <form class="rposchat-composer" id="chat-composer" autocomplete="off">
          <textarea class="rposchat-input" id="chat-input" placeholder="Écris ton message… (Entrée pour envoyer)" rows="1"></textarea>
          <button type="submit" class="rposchat-send-btn">ENVOYER</button>
        </form>
      </div>
    `;

    RPOS.$('#chat-back').addEventListener('click', () => {
      stopTyping();
      activeThread = null;
      render();
    });

    const composer = RPOS.$('#chat-composer');
    composer.addEventListener('submit', onSend);
    const input = RPOS.$('#chat-input');
    input.addEventListener('keydown', onComposerKeydown);
    input.addEventListener('input', onComposerInput);

    // Scroll bas
    const msgs = RPOS.$('#chat-msgs');
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
    setTimeout(() => { try { input.focus(); } catch (e) {} }, 30);
  }

  function renderNewThread() {
    // Some campaigns keep a PC hidden from other players' lists until a
    // narrative reveal (e.g. a late-joining or secret character) — their
    // token stays fully functional, only this visibility changes.
    // Configure via window.FarholdConfig.hiddenPjIds (array of PC ids).
    // Always visible to the GM (s.is_mj).
    const hiddenPjIds = (window.FarholdConfig && window.FarholdConfig.hiddenPjIds) || [];
    const others = RPOS.allPjs().filter(pj => pj !== s.pj_id).filter(pj => s.is_mj || !hiddenPjIds.includes(pj));
    const pjChecks = others.map(pj => {
      const info = RPOS.pjInfo(pj);
      const checked = composeRecipients.includes(pj) ? 'checked' : '';
      return `
        <label class="rposchat-roster-item">
          <input type="checkbox" value="${pj}" ${checked}>
          <span style="color:${info.color};">${RPOS.escapeHtml(info.name)}</span>
        </label>
      `;
    }).join('') || '<div class="rposchat-empty">Aucun autre PJ disponible.</div>';

    const npcChecks = npcRecipientsCache.map(npc => {
      const memberId = 'npc:' + npc.id;
      const checked = composeRecipients.includes(memberId) ? 'checked' : '';
      return `
        <label class="rposchat-roster-item" data-npc-name="${RPOS.escapeHtml(npc.name)}">
          <input type="checkbox" value="${memberId}" ${checked}>
          <span style="color:var(--rpos-amber);">◆ ${RPOS.escapeHtml(npc.name)}</span>
        </label>
      `;
    }).join('');

    root.innerHTML = appbarHTML() + `
      <div class="rposchat-new">
        <div class="rpos-panel">
          <div class="rpos-panel-title">▸ Nouvelle conversation</div>
          <div class="rpos-tiny rpos-text-dim" style="margin-bottom:10px;">Choisis les participants :</div>
          <div class="rposchat-roster">${pjChecks}</div>
          ${npcChecks ? `
          <div class="rpos-tiny rpos-text-dim" style="margin:10px 0 4px;">PNJ découverts</div>
          <div class="rposchat-roster">${npcChecks}</div>` : ''}
          <div style="text-align:right;margin-top:14px;">
            <button class="rpos-btn" id="chat-new-cancel">ANNULER</button>
            <button class="rpos-btn rpos-btn-primary" id="chat-new-create">▶ CRÉER</button>
          </div>
        </div>
      </div>
    `;

    RPOS.$('#chat-new-cancel').addEventListener('click', () => {
      composeMode = 'list';
      render();
    });
    RPOS.$('#chat-new-create').addEventListener('click', createNewThread);
  }

  // ─────────────────────────────────────────────────────
  // Actions
  // ─────────────────────────────────────────────────────
  async function createNewThread() {
    const checks = RPOS.$$('.rposchat-roster input[type=checkbox]:checked');
    if (checks.length === 0) {
      RPOS.toast('Choisis au moins une personne.', 'error');
      return;
    }
    const chosen = Array.from(checks).map(c => c.value);
    const members = [s.pj_id].concat(chosen);
    const hasNpc = chosen.some(v => v.startsWith('npc:'));

    // display_members : nécessaire pour que le PNJ s'affiche correctement
    // (nom + couleur pour les PJ, nom pour les PNJ) plutôt que son id brut.
    const myInfo = RPOS.pjInfo(s.pj_id);
    const display_members = [{ id: s.pj_id, display: myInfo.name }];
    chosen.forEach(v => {
      if (v.startsWith('npc:')) {
        const npc = npcRecipientsCache.find(n => 'npc:' + n.id === v);
        display_members.push({ id: v, display: npc ? npc.name : v.slice(4) });
      } else {
        const info = RPOS.pjInfo(v);
        display_members.push({ id: v, display: info.name });
      }
    });

    try {
      const data = await RPOS.api('/rpos/chat/threads', {
        method: 'POST',
        body: { members, kind: hasNpc ? 'npc' : 'pj', display_members },
      });
      if (!data || !data.ok) throw new Error(data && data.error || 'failed');
      composeMode = 'list';
      activeThread = data.thread.id;
      await loadThreads();
      await loadMessages(activeThread);
      render();
    } catch (e) {
      RPOS.toast('Erreur : ' + (e.message || 'inconnue'), 'error');
    }
  }

  async function onSend(ev) {
    ev.preventDefault();
    if (!activeThread) return;
    const input = RPOS.$('#chat-input');
    const text = (input.value || '').trim();
    if (!text) return;
    input.value = '';
    resizeTextarea(input);
    stopTyping();

    try {
      const data = await RPOS.api('/rpos/chat/' + encodeURIComponent(activeThread) + '/send', {
        method: 'POST',
        body: { body: text },
      });
      if (!data || !data.ok) throw new Error(data && data.error || 'failed');
      // Le message arrive via subscribe('chat')
    } catch (e) {
      RPOS.toast('Erreur envoi : ' + (e.message || 'inconnue'), 'error');
    }
  }

  function onComposerKeydown(ev) {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      RPOS.$('#chat-composer').dispatchEvent(new Event('submit'));
    }
  }

  function onComposerInput(ev) {
    resizeTextarea(ev.target);
    if (typingDebounce) clearTimeout(typingDebounce);
    typingDebounce = setTimeout(() => {
      const has = (ev.target.value || '').length > 0;
      if (has) startTyping(); else stopTyping();
    }, TYPING_DEBOUNCE_MS);
  }

  async function startTyping() {
    if (!activeThread) return;
    typingActive = true;
    if (typingTimer) { clearTimeout(typingTimer); typingTimer = null; }
    try {
      await RPOS.api('/rpos/chat/' + encodeURIComponent(activeThread) + '/typing', {
        method: 'POST', body: { active: true },
      });
    } catch (e) { /* silent */ }
    typingTimer = setTimeout(() => {
      if (typingActive) stopTyping();
    }, TYPING_LOCAL_TTL_MS);
  }

  async function stopTyping() {
    if (!typingActive || !activeThread) { typingActive = false; return; }
    typingActive = false;
    if (typingTimer) { clearTimeout(typingTimer); typingTimer = null; }
    try {
      await RPOS.api('/rpos/chat/' + encodeURIComponent(activeThread) + '/typing', {
        method: 'POST', body: { active: false },
      });
    } catch (e) { /* silent */ }
  }

  function resizeTextarea(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.min(160, ta.scrollHeight) + 'px';
  }

  // ─────────────────────────────────────────────────────
  // Utils
  // ─────────────────────────────────────────────────────
  function formatBody(s) {
    const escd = RPOS.escapeHtml(s);
    const withBr = escd.replace(/\n/g, '<br>');
    return withBr.replace(/(https?:\/\/[^\s<]+)/g,
      (m) => '<a href="' + m + '" target="_blank" rel="noopener">' + m + '</a>');
  }

  function dayKey(ts) {
    const d = new Date(ts);
    return d.getFullYear() + '-' + (d.getMonth()+1) + '-' + d.getDate();
  }

  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return "Aujourd'hui";
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Hier';
    return d.toLocaleDateString('fr-CA', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  // ─────────────────────────────────────────────────────
  // Init + long-polling temps réel via RPOS.subscribe
  // ─────────────────────────────────────────────────────
  (async function init() {
    await loadThreads();
    loadNpcRecipients().then(() => { if (composeMode === 'new') render(); });
    render();

    RPOS.subscribe('chat', async (events) => {
      // Évite de re-render pendant la composition de nouveau thread
      if (composeMode === 'new') {
        await loadThreads();
        return;
      }

      // Détecter si un événement touche le thread actif + si nouveau msg
      let touchesActive = false;
      let typingForActive = null;
      let hasNewMsg = false;
      for (const e of (events || [])) {
        if (e.thread === activeThread || (e.message && e.message.thread === activeThread)) {
          touchesActive = true;
        }
        if (e.type === 'chat_typing' && e.thread === activeThread) {
          typingForActive = e.typing || [];
        }
        if (e.type === 'chat_msg' && e.message && e.message.from_id !== s.pj_id) {
          hasNewMsg = true;
        }
      }

      await loadThreads();

      // Flash onglet si nouveau message reçu (et qu'on n'est pas focus sur le thread)
      if (hasNewMsg && window.RPOSTabNotify && document.hidden) {
        window.RPOSTabNotify.flash(2500);
      }

      if (activeThread) {
        if (touchesActive) {
          await loadMessages(activeThread);
          // markRead automatique si la fenêtre est visible
          if (!document.hidden) await markRead(activeThread);
        }
        if (typingForActive !== null) {
          typingNames = typingForActive.map(t => t.display);
        }
      }
      render();
    });

    // Heartbeat léger pour rafraîchir typing expirés (qui ne déclenchent
    // pas forcément un event chat)
    setInterval(() => {
      if (activeThread && typingNames.length > 0) {
        // re-fetch léger
        loadMessages(activeThread).then(() => render());
      }
    }, 5000);
  })();

})();
