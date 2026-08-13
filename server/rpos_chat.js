/* ============================================================
   RPOS — Module CHAT (Phase 3.A)
   ------------------------------------------------------------
   Extension ADDITIVE de rpos_routes.js.
   Ne modifie AUCUNE route existante (login / me / mail / mj).
   
   Routes ajoutées :
     GET  /rpos/chat/threads              → liste threads visibles
     POST /rpos/chat/threads              → créer/ouvrir thread (PJ↔PJ ou PJ↔PNJ)
     GET  /rpos/chat/:thread/msgs         → messages d'un thread (?since=ts)
     POST /rpos/chat/:thread/send         → envoyer un message
     POST /rpos/chat/:thread/typing       → notifier "X écrit..."
     POST /rpos/chat/:thread/read         → marquer thread comme lu
     GET  /rpos/poll/chat                 → long-polling global (badge desktop + sync)
   
   MJ-only :
     GET  /rpos/mj/chat/all                → vue MJ : tous les threads
     POST /rpos/mj/chat/impersonate        → MJ envoie un message en tant que PNJ
     POST /rpos/mj/chat/create_npc_thread  → MJ ouvre un thread depuis un PNJ vers PJ(s)
   
   Storage :
     data/rpos_chats.json   ← nouveau, format documenté en bas
   ============================================================ */

'use strict';

const RPOS_CHAT_FILE = '/data/rpos_chats.json';  // chemin complet requis par loadJsonFile/saveJsonFile de server.js — même fichier que l'ancien module, données préservées
const LONG_POLL_TIMEOUT_MS = 25000;
const POLL_TICK_MS = 800;
const TYPING_TTL_MS = 4000;       // un "typing" expire après 4s sans refresh
const MAX_MSG_LEN = 4000;
const MAX_THREAD_MEMBERS = 12;

// État volatil partagé (pas persisté) : indicateurs "en train d'écrire"
// Forme : { threadId: { userId: { display, until_ts } } }
const _typing = Object.create(null);

// Compteur de version global incrémenté à chaque écriture chat.
// Sert au long-polling : un client passe le dernier `version` qu'il a vu.
let _chatVersion = 0;

function _bumpVersion() {
  _chatVersion = (_chatVersion + 1) >>> 0 || 1;
  return _chatVersion;
}

function _now() { return Date.now(); }

function _newId(prefix) {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${y}${m}${day}_${r}`;
}

function _emptyStore() {
  return {
    threads: [],   // { id, kind:'pj'|'npc', members:[uid], display_members:[{id,display}], title, created_ts, last_ts, last_preview }
    messages: [],  // { id, thread, from, from_display, body, ts, kind:'pj'|'npc'|'sys' }
    reads: {}      // { "uid:threadId": last_read_ts }
  };
}

function _loadStore(io) {
  try {
    const raw = io.loadJsonFile(RPOS_CHAT_FILE);
    if (!raw || typeof raw !== 'object') return _emptyStore();
    return {
      threads:  Array.isArray(raw.threads)  ? raw.threads  : [],
      messages: Array.isArray(raw.messages) ? raw.messages : [],
      reads:    (raw.reads && typeof raw.reads === 'object') ? raw.reads : {}
    };
  } catch (e) {
    return _emptyStore();
  }
}

function _saveStore(io, store) {
  io.saveJsonFile(RPOS_CHAT_FILE, store);
}

/* ---------- Helpers de visibilité ---------- */

function _isThreadVisibleTo(thread, user) {
  if (!thread) return false;
  if (user.is_mj) return true;
  if (!Array.isArray(thread.members)) return false;
  return thread.members.indexOf(user.id) >= 0;
}

function _displayFor(user) {
  return user.display || user.id || 'Inconnu';
}

function _findThread(store, threadId) {
  for (let i = 0; i < store.threads.length; i++) {
    if (store.threads[i].id === threadId) return store.threads[i];
  }
  return null;
}

function _threadUnreadCount(store, thread, userId) {
  const key = userId + ':' + thread.id;
  const lastRead = store.reads[key] || 0;
  let n = 0;
  for (let i = 0; i < store.messages.length; i++) {
    const m = store.messages[i];
    if (m.thread !== thread.id) continue;
    if (m.from === userId) continue; // ne compte pas ses propres msgs
    if (m.ts > lastRead) n++;
  }
  return n;
}

function _cleanTyping(threadId) {
  const t = _typing[threadId];
  if (!t) return;
  const now = _now();
  let any = false;
  for (const uid of Object.keys(t)) {
    if (t[uid].until_ts <= now) delete t[uid];
    else any = true;
  }
  if (!any) delete _typing[threadId];
}

function _typingListFor(threadId, excludeUserId) {
  _cleanTyping(threadId);
  const t = _typing[threadId];
  if (!t) return [];
  const list = [];
  for (const uid of Object.keys(t)) {
    if (uid === excludeUserId) continue;
    list.push({ id: uid, display: t[uid].display });
  }
  return list;
}

/* ---------- Long-polling helpers ---------- */

function _waitForChange(currentVersion, deadlineTs) {
  return new Promise((resolve) => {
    const tick = () => {
      if (_chatVersion > currentVersion) return resolve({ changed: true });
      if (_now() >= deadlineTs) return resolve({ changed: false });
      setTimeout(tick, POLL_TICK_MS);
    };
    tick();
  });
}

/* ============================================================
   MOUNT
   io = { loadJsonFile, saveJsonFile, getUserFromReq }
   - getUserFromReq(req) → { id, display, is_mj } ou null
   - loadJsonFile/saveJsonFile : déjà utilisés par rpos_routes.js
   ============================================================ */

function mount(app, io) {
  if (!app || !io || !io.loadJsonFile || !io.saveJsonFile || !io.getUserFromReq) {
    throw new Error('[RPOS-CHAT] mount() requiert app + io={loadJsonFile,saveJsonFile,getUserFromReq}');
  }

  const auth = (req, res, next) => {
    const u = io.getUserFromReq(req);
    if (!u) { res.status(401).json({ ok: false, error: 'unauthorized' }); return; }
    req.rposUser = u;
    next();
  };

  const mjOnly = (req, res, next) => {
    if (!req.rposUser || !req.rposUser.is_mj) {
      res.status(403).json({ ok: false, error: 'mj_only' }); return;
    }
    next();
  };

  /* ---------- GET /rpos/chat/threads ---------- */
  app.get('/rpos/chat/threads', auth, (req, res) => {
    const store = _loadStore(io);
    const user = req.rposUser;
    const out = [];
    for (let i = 0; i < store.threads.length; i++) {
      const t = store.threads[i];
      if (!_isThreadVisibleTo(t, user)) continue;
      out.push({
        id: t.id,
        kind: t.kind,
        title: t.title || null,
        members: t.members,
        display_members: t.display_members || [],
        created_ts: t.created_ts,
        last_ts: t.last_ts || t.created_ts,
        last_preview: t.last_preview || '',
        unread: _threadUnreadCount(store, t, user.id)
      });
    }
    out.sort((a, b) => (b.last_ts || 0) - (a.last_ts || 0));
    res.json({ ok: true, threads: out, version: _chatVersion });
  });

  /* ---------- POST /rpos/chat/threads ----------
     Body : { members:[uid,...], title?, kind? }
     - kind 'pj' par défaut. kind 'npc' réservé MJ (utiliser /mj/chat/create_npc_thread).
     - si un thread existe déjà avec exactement les mêmes membres + kind, on le retourne.
  */
  app.post('/rpos/chat/threads', auth, (req, res) => {
    const user = req.rposUser;
    const body = req.body || {};
    let members = Array.isArray(body.members) ? body.members.slice() : [];
    members = members.filter(x => typeof x === 'string' && x.length > 0 && x.length < 60);
    // Un PJ (pas seulement le MJ) peut créer un thread kind:'npc' s'il inclut
    // réellement un membre npc:xxx — évite qu'un PJ ne force le kind sans
    // avoir un vrai PNJ dans la liste (le flag "découvert" est déjà appliqué
    // côté client via l'annuaire /rpos/npc-directory).
    const hasNpcMember = members.some(m => m.startsWith('npc:'));
    const kind = (body.kind === 'npc' && (user.is_mj || hasNpcMember)) ? 'npc' : 'pj';
    if (members.indexOf(user.id) < 0) members.push(user.id);
    members = Array.from(new Set(members));
    if (members.length < 2) {
      res.status(400).json({ ok: false, error: 'need_at_least_2_members' }); return;
    }
    if (members.length > MAX_THREAD_MEMBERS) {
      res.status(400).json({ ok: false, error: 'too_many_members' }); return;
    }

    const store = _loadStore(io);
    const sortedKey = members.slice().sort().join('|');
    for (let i = 0; i < store.threads.length; i++) {
      const t = store.threads[i];
      if (t.kind !== kind) continue;
      const k = (t.members || []).slice().sort().join('|');
      if (k === sortedKey) {
        return res.json({ ok: true, thread: t, reused: true });
      }
    }

    const display_members = (Array.isArray(body.display_members) ? body.display_members : [])
      .filter(d => d && typeof d.id === 'string' && typeof d.display === 'string');
    // Compléter au moins avec l'expéditeur
    if (!display_members.find(d => d.id === user.id)) {
      display_members.push({ id: user.id, display: _displayFor(user) });
    }

    const thread = {
      id: _newId('chat'),
      kind: kind,
      members: members,
      display_members: display_members,
      title: typeof body.title === 'string' ? body.title.slice(0, 80) : null,
      created_ts: _now(),
      last_ts: _now(),
      last_preview: ''
    };
    store.threads.push(thread);
    _saveStore(io, store);
    _bumpVersion();
    res.json({ ok: true, thread: thread, reused: false });
  });

  /* ---------- GET /rpos/chat/:thread/msgs?since=ts ---------- */
  app.get('/rpos/chat/:thread/msgs', auth, (req, res) => {
    const store = _loadStore(io);
    const user = req.rposUser;
    const thread = _findThread(store, req.params.thread);
    if (!thread) { res.status(404).json({ ok: false, error: 'thread_not_found' }); return; }
    if (!_isThreadVisibleTo(thread, user)) {
      res.status(403).json({ ok: false, error: 'forbidden' }); return;
    }
    const since = parseInt(req.query.since, 10) || 0;
    const msgs = [];
    for (let i = 0; i < store.messages.length; i++) {
      const m = store.messages[i];
      if (m.thread !== thread.id) continue;
      if (m.ts <= since) continue;
      msgs.push(m);
    }
    msgs.sort((a, b) => a.ts - b.ts);
    res.json({
      ok: true,
      thread: thread.id,
      messages: msgs,
      now: _now(),
      typing: _typingListFor(thread.id, user.id),
      version: _chatVersion
    });
  });

  /* ---------- POST /rpos/chat/:thread/send ----------
     Body : { body, as_npc? }     ← as_npc réservé MJ
  */
  app.post('/rpos/chat/:thread/send', auth, (req, res) => {
    const store = _loadStore(io);
    const user = req.rposUser;
    const thread = _findThread(store, req.params.thread);
    if (!thread) { res.status(404).json({ ok: false, error: 'thread_not_found' }); return; }
    if (!_isThreadVisibleTo(thread, user)) {
      res.status(403).json({ ok: false, error: 'forbidden' }); return;
    }

    const body = (req.body && typeof req.body.body === 'string') ? req.body.body : '';
    const text = body.trim();
    if (!text) { res.status(400).json({ ok: false, error: 'empty_body' }); return; }
    if (text.length > MAX_MSG_LEN) {
      res.status(400).json({ ok: false, error: 'too_long', max: MAX_MSG_LEN }); return;
    }

    // Identité réelle vs impersonation PNJ (MJ-only)
    let from = user.id;
    let from_display = _displayFor(user);
    let kind = user.is_mj ? 'sys' : 'pj';

    if (user.is_mj && req.body && req.body.as_npc) {
      const npc = req.body.as_npc;
      if (typeof npc.id === 'string' && typeof npc.display === 'string') {
        from = 'npc:' + npc.id.replace(/[^a-z0-9_\-]/gi, '').slice(0, 40);
        from_display = npc.display.slice(0, 60);
        kind = 'npc';
      }
    }

    const msg = {
      id: _newId('msg'),
      thread: thread.id,
      from: from,
      from_display: from_display,
      body: text,
      ts: _now(),
      kind: kind
    };
    store.messages.push(msg);
    thread.last_ts = msg.ts;
    thread.last_preview = text.slice(0, 80);

    // L'expéditeur a "lu" sa propre écriture
    store.reads[user.id + ':' + thread.id] = msg.ts;

    // Clear typing pour cet utilisateur sur ce thread
    if (_typing[thread.id]) {
      delete _typing[thread.id][user.id];
      _cleanTyping(thread.id);
    }

    _saveStore(io, store);
    _bumpVersion();

    // Déclenche la réponse IA du/des PNJ du thread, si applicable.
    // Fire-and-forget : ne bloque jamais la réponse à l'expéditeur.
    if (typeof io.triggerNpcChatReply === 'function') {
      try { io.triggerNpcChatReply(thread, msg, user); }
      catch (e) { console.error('[RPOS-CHAT] triggerNpcChatReply:', e.message); }
    }

    res.json({ ok: true, message: msg });
  });

  /* ---------- POST /rpos/chat/:thread/typing ----------
     Body : { active: true|false }
     N'écrit PAS sur disque — état volatil en RAM.
  */
  app.post('/rpos/chat/:thread/typing', auth, (req, res) => {
    const store = _loadStore(io);
    const user = req.rposUser;
    const thread = _findThread(store, req.params.thread);
    if (!thread) { res.status(404).json({ ok: false, error: 'thread_not_found' }); return; }
    if (!_isThreadVisibleTo(thread, user)) {
      res.status(403).json({ ok: false, error: 'forbidden' }); return;
    }
    const active = !!(req.body && req.body.active);
    if (!_typing[thread.id]) _typing[thread.id] = Object.create(null);
    if (active) {
      _typing[thread.id][user.id] = {
        display: _displayFor(user),
        until_ts: _now() + TYPING_TTL_MS
      };
      _bumpVersion(); // déclenche le long-poll des destinataires
    } else {
      delete _typing[thread.id][user.id];
      _cleanTyping(thread.id);
      _bumpVersion();
    }
    res.json({ ok: true, typing: _typingListFor(thread.id, user.id) });
  });

  /* ---------- POST /rpos/chat/:thread/read ---------- */
  app.post('/rpos/chat/:thread/read', auth, (req, res) => {
    const store = _loadStore(io);
    const user = req.rposUser;
    const thread = _findThread(store, req.params.thread);
    if (!thread) { res.status(404).json({ ok: false, error: 'thread_not_found' }); return; }
    if (!_isThreadVisibleTo(thread, user)) {
      res.status(403).json({ ok: false, error: 'forbidden' }); return;
    }
    store.reads[user.id + ':' + thread.id] = _now();
    _saveStore(io, store);
    _bumpVersion();
    res.json({ ok: true });
  });

  /* ---------- GET /rpos/poll/chat?since=version&long=1 ----------
     Long-polling global chat — pour badge desktop + sync générale.
     Réponse :
       { ok, version, unread_total, threads:[{id, unread, last_ts}] }
  */
  app.get('/rpos/poll/chat', auth, async (req, res) => {
    const user = req.rposUser;
    const sinceVersion = parseInt(req.query.since, 10) || 0;
    const longMode = req.query.long === '1';

    if (longMode && _chatVersion <= sinceVersion) {
      const deadline = _now() + LONG_POLL_TIMEOUT_MS;
      await _waitForChange(sinceVersion, deadline);
    }

    const store = _loadStore(io);
    let unread_total = 0;
    const threads = [];
    for (let i = 0; i < store.threads.length; i++) {
      const t = store.threads[i];
      if (!_isThreadVisibleTo(t, user)) continue;
      const n = _threadUnreadCount(store, t, user.id);
      unread_total += n;
      threads.push({ id: t.id, unread: n, last_ts: t.last_ts || t.created_ts });
    }

    res.json({
      ok: true,
      version: _chatVersion,
      unread_total: unread_total,
      threads: threads
    });
  });

  /* ============================================================
     ROUTES MJ
     ============================================================ */

  /* ---------- GET /rpos/mj/chat/all ---------- */
  app.get('/rpos/mj/chat/all', auth, mjOnly, (req, res) => {
    const store = _loadStore(io);
    const out = [];
    for (let i = 0; i < store.threads.length; i++) {
      const t = store.threads[i];
      let msgCount = 0;
      let lastFrom = null;
      for (let j = 0; j < store.messages.length; j++) {
        if (store.messages[j].thread === t.id) {
          msgCount++;
          lastFrom = store.messages[j].from_display;
        }
      }
      out.push({
        id: t.id,
        kind: t.kind,
        title: t.title,
        members: t.members,
        display_members: t.display_members || [],
        last_ts: t.last_ts || t.created_ts,
        last_preview: t.last_preview || '',
        msg_count: msgCount,
        last_from: lastFrom
      });
    }
    out.sort((a, b) => (b.last_ts || 0) - (a.last_ts || 0));
    res.json({ ok: true, threads: out, version: _chatVersion });
  });

  /* ---------- POST /rpos/mj/chat/create_npc_thread ----------
     Body : { npc:{id,display}, recipients:[uid,...], title? }
     Crée un thread où le PNJ est "membre virtuel" représenté par les recipients
     + le MJ. Les PJ voient un thread avec le PNJ comme participant.
  */
  app.post('/rpos/mj/chat/create_npc_thread', auth, mjOnly, (req, res) => {
    const body = req.body || {};
    const npc = body.npc;
    if (!npc || typeof npc.id !== 'string' || typeof npc.display !== 'string') {
      res.status(400).json({ ok: false, error: 'bad_npc' }); return;
    }
    const recipients = Array.isArray(body.recipients)
      ? body.recipients.filter(x => typeof x === 'string' && x.length > 0).slice(0, MAX_THREAD_MEMBERS - 1)
      : [];
    if (recipients.length === 0) {
      res.status(400).json({ ok: false, error: 'need_recipients' }); return;
    }

    const npcMemberId = 'npc:' + npc.id.replace(/[^a-z0-9_\-]/gi, '').slice(0, 40);
    const members = Array.from(new Set(recipients.concat([npcMemberId])));
    const display_members = recipients.map(uid => ({ id: uid, display: uid }))
      .concat([{ id: npcMemberId, display: npc.display }]);

    const store = _loadStore(io);
    const thread = {
      id: _newId('chat'),
      kind: 'npc',
      members: members,
      display_members: display_members,
      title: typeof body.title === 'string' ? body.title.slice(0, 80) : null,
      created_ts: _now(),
      last_ts: _now(),
      last_preview: ''
    };
    store.threads.push(thread);
    _saveStore(io, store);
    _bumpVersion();
    res.json({ ok: true, thread: thread });
  });

  /* ---------- POST /rpos/mj/chat/impersonate ----------
     Body : { thread, npc:{id,display}, body }
     Envoie un message dans thread en tant que PNJ.
  */
  app.post('/rpos/mj/chat/impersonate', auth, mjOnly, (req, res) => {
    const body = req.body || {};
    const npc = body.npc;
    if (!npc || typeof npc.id !== 'string' || typeof npc.display !== 'string') {
      res.status(400).json({ ok: false, error: 'bad_npc' }); return;
    }
    const text = (typeof body.body === 'string' ? body.body : '').trim();
    if (!text) { res.status(400).json({ ok: false, error: 'empty_body' }); return; }
    if (text.length > MAX_MSG_LEN) {
      res.status(400).json({ ok: false, error: 'too_long' }); return;
    }
    const store = _loadStore(io);
    const thread = _findThread(store, body.thread);
    if (!thread) { res.status(404).json({ ok: false, error: 'thread_not_found' }); return; }

    const msg = {
      id: _newId('msg'),
      thread: thread.id,
      from: 'npc:' + npc.id.replace(/[^a-z0-9_\-]/gi, '').slice(0, 40),
      from_display: npc.display.slice(0, 60),
      body: text,
      ts: _now(),
      kind: 'npc'
    };
    store.messages.push(msg);
    thread.last_ts = msg.ts;
    thread.last_preview = text.slice(0, 80);
    _saveStore(io, store);
    _bumpVersion();
    res.json({ ok: true, message: msg });
  });

  console.log('[RPOS-CHAT] Routes mounted (chat threads, msgs, typing, poll, mj impersonate)');
}

module.exports = { mount };

/* ============================================================
   Format de rpos_chats.json
   ------------------------------------------------------------
   {
     "threads": [
       {
         "id": "chat_20260601_a1b2c3",
         "kind": "pj" | "npc",
         "members": ["kael", "lorian"],
         "display_members": [
           {"id":"kael","display":"Kael"},
           {"id":"lorian","display":"Lorian Hale"}
         ],
         "title": null,
         "created_ts": 1748000000000,
         "last_ts": 1748000000000,
         "last_preview": "à plus tard"
       }
     ],
     "messages": [
       {
         "id": "msg_20260601_xxx",
         "thread": "chat_20260601_a1b2c3",
         "from": "kael",
         "from_display": "Kael",
         "body": "salut",
         "ts": 1748000000000,
         "kind": "pj" | "npc" | "sys"
       }
     ],
     "reads": {
       "kael:chat_20260601_a1b2c3": 1748000000000
     }
   }
   ============================================================ */
