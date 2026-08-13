/* ═══════════════════════════════════════════════════════════════
   RPOS Routes Module
   À inclure dans server/server.js via :

     const rpos = require('./rpos_routes');
     rpos.mount(app, { loadJsonFile, saveJsonFile });

   Toutes les routes sont préfixées /rpos/.
   Aucune route existante n'est modifiée.
   ═══════════════════════════════════════════════════════════════ */

'use strict';

const path = require('path');
const fs = require('fs');

// ─────────────────────────────────────────────────────────
// Fichiers de données (chemins relatifs au container)
// ─────────────────────────────────────────────────────────
const RPOS_MAIL_FILE     = '/data/rpos_mail.json';
const RPOS_CHAT_FILE     = '/data/rpos_chats.json';
const RPOS_SESSIONS_FILE = '/data/rpos_sessions.json';
const RPOS_NPCS_FILE     = '/data/rpos_npc_personas.json';

// ─────────────────────────────────────────────────────────
// Campaign config — loaded once, provides PJ tokens, NPC portrait
// mappings, and a short setting description used when bootstrapping
// AI NPC personas. Kept outside the public engine repo (see
// .gitignore) since it's campaign-specific, not engine code.
//
// Expected /data/campaign_config.json shape:
//   {
//     "pjTokens": {
//       "<random-token>": { "id": "alice", "name": "Alice",
//                            "email": "alice@ship.iiss", "is_mj": false },
//       ...
//       "<mj-token>":     { "id": "mj", "name": "MJ",
//                            "email": "mj@campaign.local", "is_mj": true }
//     },
//     "npcPortraits": {
//       "NPC Display Name": "npc-portrait-slug"
//     },
//     "settingBlurb": "One or two sentences describing your campaign's
//       universe/tone, injected into the AI NPC persona bootstrap prompt
//       so generated NPCs fit your setting."
//   }
//
// IMPORTANT : if you change a token in this file, update the matching
// pj/*.html page (or window.FarholdConfig.pjTokens client-side) too.
// ─────────────────────────────────────────────────────────
const CAMPAIGN_CONFIG_FILE = '/data/campaign_config.json';
const DEFAULT_SETTING_BLURB =
  'une campagne de science-fiction spatiale (règles Mongoose Traveller 2e ou équivalent)';

function loadCampaignConfig() {
  try {
    if (fs.existsSync(CAMPAIGN_CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CAMPAIGN_CONFIG_FILE, 'utf8'));
      if (cfg.pjTokens && Object.keys(cfg.pjTokens).length) {
        return {
          pjTokens: cfg.pjTokens,
          npcPortraits: cfg.npcPortraits || {},
          settingBlurb: cfg.settingBlurb || DEFAULT_SETTING_BLURB,
        };
      }
    }
  } catch (e) {
    console.error('[RPOS] Failed to load ' + CAMPAIGN_CONFIG_FILE + ', using demo roster:', e.message);
  }
  console.warn('[RPOS] No campaign config found at ' + CAMPAIGN_CONFIG_FILE + ' — booting with a demo roster. Create that file with your own PC roster before real play.');
  return {
    pjTokens: {
      'DEMO-TOKEN-ALICE': { id: 'alice', name: 'Alice', email: 'alice@ship.iiss', is_mj: false },
      'DEMO-TOKEN-BOB':   { id: 'bob',   name: 'Bob',   email: 'bob@ship.iiss',   is_mj: false },
      'DEMO-TOKEN-MJ':    { id: 'mj',    name: 'MJ',    email: 'mj@campaign.local', is_mj: true },
    },
    npcPortraits: {},
    settingBlurb: DEFAULT_SETTING_BLURB,
  };
}

const CAMPAIGN_CONFIG = loadCampaignConfig();
const PJ_TOKENS = CAMPAIGN_CONFIG.pjTokens;

// ─────────────────────────────────────────────────────────
// Storage helpers (injectés depuis server.js pour cohérence)
// ─────────────────────────────────────────────────────────
let loadJsonFile, saveJsonFile;

function ensureFile(filepath, defaultContent) {
  // Si le fichier n'existe pas, le créer avec le défaut.
  // loadJsonFile devrait déjà faire ça mais on est explicite.
  try {
    const data = loadJsonFile(filepath, defaultContent);
    return data;
  } catch (e) {
    return defaultContent;
  }
}

// ─────────────────────────────────────────────────────────
// Event bus interne pour long-polling
// Quand un message arrive, on notifie tous les waiters
// ─────────────────────────────────────────────────────────
const waiters = {
  mail: [],  // [{ since, resolve, timer }]
  chat: [],
};

function notifyChannel(channel) {
  const list = waiters[channel] || [];
  // On wake-up tous les waiters — ils vont re-fetcher et filtrer
  for (const w of list) {
    try {
      clearTimeout(w.timer);
      w.resolve();
    } catch (e) {}
  }
  waiters[channel] = [];
}

function waitForChannel(channel, timeoutMs) {
  return new Promise(resolve => {
    const w = { resolve: resolve, timer: null };
    w.timer = setTimeout(() => {
      // Timeout : on retire ce waiter
      waiters[channel] = (waiters[channel] || []).filter(x => x !== w);
      resolve();
    }, timeoutMs);
    if (!waiters[channel]) waiters[channel] = [];
    waiters[channel].push(w);
  });
}

// ─────────────────────────────────────────────────────────
// Auth middleware
// Token transmis via header X-RPOS-Token
// ─────────────────────────────────────────────────────────
function requireToken(req, res, next) {
  const token = req.headers['x-rpos-token'] || req.query.token;
  if (!token) {
    return res.status(401).json({ error: 'no_token' });
  }
  const user = PJ_TOKENS[token];
  if (!user) {
    return res.status(401).json({ error: 'invalid_token' });
  }
  req.rposUser = { token: token, ...user };
  next();
}

function requireMJ(req, res, next) {
  if (!req.rposUser || !req.rposUser.is_mj) {
    return res.status(403).json({ error: 'mj_only' });
  }
  next();
}

// ─────────────────────────────────────────────────────────
// ID generator simple
// ─────────────────────────────────────────────────────────
let _idCounter = 0;
function genId(prefix) {
  _idCounter = (_idCounter + 1) % 1000;
  return `${prefix}_${Date.now().toString(36)}_${_idCounter}`;
}

// ─────────────────────────────────────────────────────────
// Update session activity (pour la console MJ)
// ─────────────────────────────────────────────────────────
function touchSession(pj_id) {
  const data = ensureFile(RPOS_SESSIONS_FILE, { sessions: {} });
  if (!data.sessions) data.sessions = {};
  data.sessions[pj_id] = {
    last_seen: Date.now(),
  };
  saveJsonFile(RPOS_SESSIONS_FILE, data);
}

// ═════════════════════════════════════════════════════════
// ROUTES
// ═════════════════════════════════════════════════════════
// Portraits (additif) — même table que assets/npc/, au niveau module pour
// être accessible à la fois depuis les routes (dans mount()) et depuis
// storeDraft() (fonction indépendante appelée par les hooks de chat/mail).
// Portraits (additif) — même table que assets/npc/, au niveau module pour
// être accessible à la fois depuis les routes (dans mount()) et depuis
// storeDraft() (fonction indépendante appelée par les hooks de chat/mail).
// Loaded from CAMPAIGN_CONFIG.npcPortraits (see campaign config above) —
// campaign-specific, not hardcoded in the engine.
const NPC_PORTRAIT_MAP = CAMPAIGN_CONFIG.npcPortraits;
function portraitFor(name) {
  const slug = NPC_PORTRAIT_MAP[name];
  return slug ? '/assets/npc/' + slug + '.webp' : null;
}

function mount(app, deps) {
  loadJsonFile = deps.loadJsonFile;
  saveJsonFile = deps.saveJsonFile;

  if (typeof loadJsonFile !== 'function' || typeof saveJsonFile !== 'function') {
    throw new Error('rpos_routes: loadJsonFile and saveJsonFile must be provided');
  }

  // ─────────────────────────────────────────────────────
  // POST /rpos/login — échange token magique contre session
  // ─────────────────────────────────────────────────────
  app.post('/rpos/login', function(req, res) {
    const token = req.body && req.body.token;
    if (!token) return res.status(400).json({ error: 'token_required' });
    const user = PJ_TOKENS[token];
    if (!user) return res.status(401).json({ error: 'invalid_token' });
    touchSession(user.id);
    res.json({
      ok: true,
      pj_id: user.id,
      is_mj: !!user.is_mj,
      display_name: user.name,
      email: user.email,
    });
  });

  // ─────────────────────────────────────────────────────
  // GET /rpos/me — info session actuelle (pour debug)
  // ─────────────────────────────────────────────────────
  app.get('/rpos/me', requireToken, function(req, res) {
    touchSession(req.rposUser.id);
    res.json({
      pj_id: req.rposUser.id,
      is_mj: req.rposUser.is_mj,
      display_name: req.rposUser.name,
      email: req.rposUser.email,
    });
  });

  // ─────────────────────────────────────────────────────
  // GET /rpos/poll/:channel?since=ts&long=1
  // Long-polling : attend qu'un événement arrive.
  // Retourne { events: [...], now: ts }
  // ─────────────────────────────────────────────────────
  app.get('/rpos/poll/:channel', requireToken, async function(req, res) {
    const channel = req.params.channel;
    const since = parseInt(req.query.since || '0', 10);
    const long = req.query.long === '1';
    const user = req.rposUser;

    touchSession(user.id);

    if (!['mail', 'chat'].includes(channel)) {
      return res.status(400).json({ error: 'invalid_channel' });
    }

    // Fonction pour récupérer les événements pertinents pour cet utilisateur
    function fetchEvents() {
      if (channel === 'mail') {
        const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
        const msgs = data.messages || [];
        return msgs
          .filter(m => isMailVisibleTo(m, user))
          .filter(m => (m.timestamp || 0) > since || (m._updated || 0) > since)
          .map(m => ({
            type: 'mail',
            id: m.id,
            ts: Math.max(m.timestamp || 0, m._updated || 0),
            message: m,
          }))
          .sort((a, b) => a.ts - b.ts);
      }
      if (channel === 'chat') {
        const cdata = ensureFile(RPOS_CHAT_FILE, { threads: [], messages: [], reads: {} });
        const events = [];

        // Messages nouveaux visibles à cet utilisateur
        for (const m of (cdata.messages || [])) {
          if ((m.timestamp || 0) <= since) continue;
          const t = (cdata.threads || []).find(x => x.id === m.thread);
          if (!t) continue;
          if (!isThreadVisibleTo(t, user)) continue;
          events.push({ type: 'chat_msg', id: m.id, ts: m.timestamp, thread: m.thread, message: m });
        }

        // Nouveaux threads (création visible à l'utilisateur)
        for (const t of (cdata.threads || [])) {
          if ((t.created_ts || 0) <= since) continue;
          if (!isThreadVisibleTo(t, user)) continue;
          events.push({ type: 'chat_thread', id: t.id, ts: t.created_ts, thread: t });
        }

        // Typing indicators visibles (sur threads où l'utilisateur est membre)
        for (const t of (cdata.threads || [])) {
          if (!isThreadVisibleTo(t, user)) continue;
          const tlist = getTypingList(t.id, user.id);
          if (tlist.length > 0) {
            events.push({ type: 'chat_typing', thread: t.id, ts: Date.now(), typing: tlist });
          }
        }

        return events.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      }
      return [];
    }

    let events = fetchEvents();

    if (events.length === 0 && long) {
      // Attendre un événement (max 25s)
      await waitForChannel(channel, 25000);
      events = fetchEvents();
    }

    res.json({
      events: events,
      now: Date.now(),
    });
  });

  // ─────────────────────────────────────────────────────
  // ═════════════════════════════════════════════════════
  // MAIL ROUTES — Phase 2
  // ═════════════════════════════════════════════════════
  // ─────────────────────────────────────────────────────

  // GET /rpos/mail/inbox
  app.get('/rpos/mail/inbox', requireToken, function(req, res) {
    const user = req.rposUser;
    touchSession(user.id);
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const msgs = (data.messages || [])
      .filter(m => isMailVisibleTo(m, user))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    res.json({ messages: msgs });
  });

  // GET /rpos/mail/sent
  app.get('/rpos/mail/sent', requireToken, function(req, res) {
    const user = req.rposUser;
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const msgs = (data.messages || [])
      .filter(m => isMailSentBy(m, user))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    res.json({ messages: msgs });
  });

  // GET /rpos/mail/:id
  app.get('/rpos/mail/:id', requireToken, function(req, res) {
    const user = req.rposUser;
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const msg = (data.messages || []).find(m => m.id === req.params.id);
    if (!msg) return res.status(404).json({ error: 'not_found' });
    if (!isMailVisibleTo(msg, user) && !isMailSentBy(msg, user) && !user.is_mj) {
      return res.status(403).json({ error: 'forbidden' });
    }
    res.json({ message: msg });
  });

  // POST /rpos/mail/send
  // Body : { from?, to: [...], cc?: [...], subject, body, attachments? }
  // PJ : from forcé à l'utilisateur. MJ : peut spoofer le from.
  app.post('/rpos/mail/send', requireToken, function(req, res) {
    const user = req.rposUser;
    const b = req.body || {};

    if (!Array.isArray(b.to) || b.to.length === 0) {
      return res.status(400).json({ error: 'to_required' });
    }
    if (!b.subject || typeof b.subject !== 'string') {
      return res.status(400).json({ error: 'subject_required' });
    }
    if (typeof b.body !== 'string') {
      return res.status(400).json({ error: 'body_required' });
    }

    // Sécurité from : seul le MJ peut envoyer "en tant que" quelqu'un d'autre
    let from, from_display, from_id;
    if (user.is_mj && b.from) {
      from = b.from;
      from_display = b.from_display || b.from;
      from_id = b.from_id || null; // null = PNJ (pas un PJ)
    } else {
      from = user.email;
      from_display = user.name;
      from_id = user.id;
    }

    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    if (!data.messages) data.messages = [];

    const msg = {
      id: genId('mail'),
      from: from,
      from_display: from_display,
      from_id: from_id,
      to: b.to,
      cc: b.cc || [],
      subject: b.subject,
      body: b.body,
      attachments: b.attachments || [],
      timestamp: Date.now(),
      read_by: [],
      sent_by: user.id,
      sent_by_mj: !!user.is_mj,
    };
    data.messages.push(msg);
    saveJsonFile(RPOS_MAIL_FILE, data);
    notifyChannel('mail');

    // Phase 4 : trigger IA si destinataire = PNJ avec persona
    try { triggerNpcMailReply(msg, user); } catch (e) { console.error('[RPOS-AI] mail trigger:', e.message); }

    res.json({ ok: true, message: msg });
  });

  // POST /rpos/mail/:id/read — marquer comme lu
  app.post('/rpos/mail/:id/read', requireToken, function(req, res) {
    const user = req.rposUser;
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const msg = (data.messages || []).find(m => m.id === req.params.id);
    if (!msg) return res.status(404).json({ error: 'not_found' });
    if (!isMailVisibleTo(msg, user)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    if (!msg.read_by) msg.read_by = [];
    if (!msg.read_by.includes(user.id)) {
      msg.read_by.push(user.id);
      msg._updated = Date.now();
      saveJsonFile(RPOS_MAIL_FILE, data);
      notifyChannel('mail');
    }
    res.json({ ok: true });
  });

  // DELETE /rpos/mail/:id — MJ uniquement
  app.delete('/rpos/mail/:id', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const idx = (data.messages || []).findIndex(m => m.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'not_found' });
    data.messages.splice(idx, 1);
    saveJsonFile(RPOS_MAIL_FILE, data);
    notifyChannel('mail');
    res.json({ ok: true });
  });

  // ─────────────────────────────────────────────────────
  // MJ CONSOLE
  // ─────────────────────────────────────────────────────

  // GET /rpos/mj/state — vue d'ensemble pour console MJ
  app.get('/rpos/mj/state', requireToken, requireMJ, function(req, res) {
    const sessions = ensureFile(RPOS_SESSIONS_FILE, { sessions: {} });
    const mail = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const now = Date.now();
    const ACTIVE_THRESHOLD = 5 * 60 * 1000; // 5 min

    const pjStates = {};
    for (const pjId of Object.values(PJ_TOKENS).filter(u => !u.is_mj).map(u => u.id)) {
      const sess = (sessions.sessions || {})[pjId];
      pjStates[pjId] = {
        last_seen: sess ? sess.last_seen : null,
        is_active: sess && (now - sess.last_seen) < ACTIVE_THRESHOLD,
        unread_mail: (mail.messages || [])
          .filter(m => isMailVisibleToId(m, pjId))
          .filter(m => !(m.read_by || []).includes(pjId))
          .length,
      };
    }

    res.json({
      pj_states: pjStates,
      total_mails: (mail.messages || []).length,
      server_time: now,
    });
  });

  // GET /rpos/mj/all-mail — toutes les conversations (MJ uniquement)
  app.get('/rpos/mj/all-mail', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    const msgs = (data.messages || []).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    res.json({ messages: msgs });
  });

  // POST /rpos/mj/seed-data — crée un email d'exemple pour tester (dev only)
  app.post('/rpos/mj/seed-data', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
    if (!data.messages) data.messages = [];

    const seedMsgs = [
      {
        id: genId('mail'),
        from: 'dispatch@campaign.local',
        from_display: 'Mission Control',
        from_id: null,
        to: Object.values(PJ_TOKENS).filter(u => !u.is_mj).map(u => u.id),
        cc: [],
        subject: 'Welcome aboard — access confirmed',
        body: "Welcome aboard.\n\nThis message confirms your access to the ship's comms system has been activated. All future communications will go through this channel.\n\nMission briefing is attached to your datapad.\n\nSafe travels.\n\n—\nMission Control",
        attachments: [],
        timestamp: Date.now() - 7200000,
        read_by: [],
        sent_by: 'mj',
        sent_by_mj: true,
      },
      {
        id: genId('mail'),
        from: 'dispatch@iiss-registry.imp',
        from_display: 'IISS Auto-Dispatch',
        from_id: null,
        to: [Object.values(PJ_TOKENS).filter(u => !u.is_mj)[0] ? Object.values(PJ_TOKENS).filter(u => !u.is_mj)[0].id : 'alice'],
        cc: [],
        subject: '[AUTO] License renewal — 90 days',
        body: "Officer,\n\nYour Scout license renewal is due in 90 standard days. Standard renewal procedure applies via your nearest Highport.\n\nNo immediate action required.\n\n—\nIISS Auto-Dispatch System",
        attachments: [],
        timestamp: Date.now() - 3600000,
        read_by: [],
        sent_by: 'mj',
        sent_by_mj: true,
      },
    ];
    for (const m of seedMsgs) data.messages.push(m);
    saveJsonFile(RPOS_MAIL_FILE, data);
    notifyChannel('mail');
    res.json({ ok: true, seeded: seedMsgs.length });
  });

  // ═════════════════════════════════════════════════════
  // CHAT ROUTES — migré vers rpos_chat.js (module dédié, Phase 3
  // complète : threads PJ↔PJ/PJ↔PNJ, typing, long-polling dédié
  // /rpos/poll/chat, limite de membres, version bump temps réel).
  // Les anciennes routes chat de ce fichier ont été retirées ici
  // pour laisser la place aux routes équivalentes (et plus complètes)
  // de rpos_chat.js, monté juste après ce module dans server.js.
  // Le format de stockage /data/rpos_chats.json est resté identique
  // ({threads, messages, reads}) — aucune donnée existante perdue.
  // ═════════════════════════════════════════════════════

  // ═════════════════════════════════════════════════════
  // ─────────────────────────────────────────────────────
  // PHASE 4 — PERSONAS PNJ + IA (Claude Haiku/Sonnet)
  // ─────────────────────────────────────────────────────
  // ═════════════════════════════════════════════════════

  // ─── GET /rpos/mj/npc/personas ───
  // Portraits (additif) — voir portraitFor() au niveau module, plus haut.

  app.get('/rpos/mj/npc/personas', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    // Enrichit à la volée les personas déjà enregistrées avant cet ajout —
    // aucune migration de fichier nécessaire.
    const personas = (data.personas || []).map(p => ({
      ...p, portrait: p.portrait || portraitFor(p.name)
    }));
    res.json({ personas });
  });

  // GET /rpos/npc-directory — annuaire PNJ accessible aux PJ (pas MJ-only).
  // Volontairement minimal : id/name/email/portrait seulement — jamais le
  // system_prompt ni aucun champ confidentiel. Sert à peupler les listes de
  // destinataires mail/chat côté client (croisé avec le flag "découvert" de
  // pnj.html, qui lui reste géré séparément côté MJ).
  app.get('/rpos/npc-directory', requireToken, function(req, res) {
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    const directory = (data.personas || [])
      .filter(p => p.mode !== 'off' && p.email)
      .map(p => ({ id: p.id, name: p.name, email: p.email, portrait: p.portrait || portraitFor(p.name) }));
    res.json({ npcs: directory });
  });

  // ─── POST /rpos/mj/npc/personas — créer/maj ───
  app.post('/rpos/mj/npc/personas', requireToken, requireMJ, function(req, res) {
    const b = req.body || {};
    if (!b.id || typeof b.id !== 'string') return res.status(400).json({ error: 'id_required' });
    if (!b.name || typeof b.name !== 'string') return res.status(400).json({ error: 'name_required' });
    if (!b.system_prompt || typeof b.system_prompt !== 'string') {
      return res.status(400).json({ error: 'system_prompt_required' });
    }
    const validModes = ['off', 'draft', 'auto'];
    const mode = validModes.includes(b.mode) ? b.mode : 'draft';

    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    if (!data.personas) data.personas = [];

    const persona = {
      id: String(b.id).toLowerCase().replace(/[^a-z0-9_\-]/g, '').slice(0, 40),
      name: String(b.name).slice(0, 60),
      email: b.email ? String(b.email).slice(0, 120) : null,
      mode: mode,
      model: b.model || 'claude-haiku-4-5-20251001',
      temperature: typeof b.temperature === 'number' ? Math.max(0, Math.min(2, b.temperature)) : 0.8,
      max_tokens: typeof b.max_tokens === 'number' ? Math.max(50, Math.min(1000, b.max_tokens)) : 350,
      system_prompt: String(b.system_prompt).slice(0, 8000),
      voice_hints: b.voice_hints ? String(b.voice_hints).slice(0, 500) : '',
      portrait: portraitFor(String(b.name).slice(0, 60)),
      last_updated: Date.now(),
    };
    const idx = data.personas.findIndex(p => p.id === persona.id);
    if (idx >= 0) data.personas[idx] = persona;
    else data.personas.push(persona);
    saveJsonFile(RPOS_NPCS_FILE, data);
    res.json({ ok: true, persona: persona });
  });

  // ─── DELETE /rpos/mj/npc/personas/:id ───
  app.delete('/rpos/mj/npc/personas/:id', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    const idx = (data.personas || []).findIndex(p => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'not_found' });
    data.personas.splice(idx, 1);
    saveJsonFile(RPOS_NPCS_FILE, data);
    res.json({ ok: true });
  });

  // ─── POST /rpos/mj/npc/personas/:id/mode — toggle off/draft/auto ───
  app.post('/rpos/mj/npc/personas/:id/mode', requireToken, requireMJ, function(req, res) {
    const mode = req.body && req.body.mode;
    if (!['off', 'draft', 'auto'].includes(mode)) {
      return res.status(400).json({ error: 'bad_mode' });
    }
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    const p = (data.personas || []).find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'not_found' });
    p.mode = mode;
    p.last_updated = Date.now();
    saveJsonFile(RPOS_NPCS_FILE, data);
    res.json({ ok: true, persona: p });
  });

  // ─── GET /rpos/mj/npc/drafts — brouillons IA en attente ───
  app.get('/rpos/mj/npc/drafts', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    const cutoff = Date.now() - 86400000; // purge 24h
    const drafts = (data.drafts || []).filter(d => (d.created_ts || 0) > cutoff)
      .map(d => ({ ...d, persona: { ...d.persona, portrait: d.persona.portrait || portraitFor(d.persona.name) } }));
    res.json({ drafts: drafts });
  });

  // ─── POST /rpos/mj/npc/drafts/:id/approve ───
  app.post('/rpos/mj/npc/drafts/:id/approve', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    const idx = (data.drafts || []).findIndex(d => d.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'not_found' });
    const draft = data.drafts[idx];
    const editedBody = (req.body && typeof req.body.body === 'string')
      ? req.body.body.trim() : draft.body;
    if (!editedBody) return res.status(400).json({ error: 'empty_body' });

    if (draft.channel === 'chat') {
      postNpcChatMessage(draft.thread_id, draft.persona, editedBody);
    } else if (draft.channel === 'mail') {
      postNpcMail(draft.original_mail, draft.persona, editedBody);
    }
    data.drafts.splice(idx, 1);
    saveJsonFile(RPOS_NPCS_FILE, data);
    res.json({ ok: true });
  });

  // ─── POST /rpos/mj/npc/drafts/:id/reject ───
  app.post('/rpos/mj/npc/drafts/:id/reject', requireToken, requireMJ, function(req, res) {
    const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
    const idx = (data.drafts || []).findIndex(d => d.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'not_found' });
    data.drafts.splice(idx, 1);
    saveJsonFile(RPOS_NPCS_FILE, data);
    res.json({ ok: true });
  });

  // ─── GET /rpos/mj/npc/pending — auto-replies en attente ───
  app.get('/rpos/mj/npc/pending', requireToken, requireMJ, function(req, res) {
    const out = [];
    for (const pid of Object.keys(_aiPending)) {
      const p = _aiPending[pid];
      out.push({
        persona_id: pid,
        persona_name: p.persona_name,
        channel: p.channel,
        thread_id: p.thread_id,
        scheduled_for: p.scheduled_for,
        remaining_ms: Math.max(0, p.scheduled_for - Date.now()),
      });
    }
    res.json({ pending: out });
  });

  // ─── POST /rpos/mj/npc/auto-cancel/:persona_id ───
  app.post('/rpos/mj/npc/auto-cancel/:persona_id', requireToken, requireMJ, function(req, res) {
    const pid = req.params.persona_id;
    if (_aiPending[pid]) {
      try { clearTimeout(_aiPending[pid].timer); } catch (e) {}
      delete _aiPending[pid];
      notifyChannel('chat');
      notifyChannel('mail');
      return res.json({ ok: true, cancelled: true });
    }
    res.json({ ok: true, cancelled: false });
  });

  // ─── POST /rpos/mj/npc/ai-suggest — génère un brouillon à la demande ───
  // Body : { thread, persona_id }
  app.post('/rpos/mj/npc/ai-suggest', requireToken, requireMJ, async function(req, res) {
    const b = req.body || {};
    const persona = getPersonaById(b.persona_id);
    if (!persona) return res.status(404).json({ error: 'persona_not_found' });

    const chatData = ensureFile(RPOS_CHAT_FILE, { threads: [], messages: [], reads: {} });
    const thread = (chatData.threads || []).find(t => t.id === b.thread);
    if (!thread) return res.status(404).json({ error: 'thread_not_found' });

    try {
      const reply = await generateNpcReply(persona, thread, chatData.messages || [], 'chat');
      res.json({ ok: true, text: reply });
    } catch (e) {
      res.status(500).json({ error: 'ai_failed', detail: e.message });
    }
  });

  console.log('[RPOS] Routes mounted (login, mail, mj-console, chat, ai-npc)');
}

// ─────────────────────────────────────────────────────────
// Helpers : visibilité mail
// ─────────────────────────────────────────────────────────
function isMailVisibleTo(msg, user) {
  if (!msg) return false;
  if (user.is_mj) return true; // MJ voit tout
  return isMailVisibleToId(msg, user.id);
}

function isMailVisibleToId(msg, pjId) {
  const to = msg.to || [];
  const cc = msg.cc || [];
  return to.includes(pjId) || cc.includes(pjId) || to.includes('*');
}

function isMailSentBy(msg, user) {
  if (msg.from_id && msg.from_id === user.id) return true;
  if (msg.sent_by === user.id) return true;
  return false;
}

// ─────────────────────────────────────────────────────────
// Helpers : chat (Phase 3)
// ─────────────────────────────────────────────────────────
function isThreadVisibleTo(thread, user) {
  if (!thread) return false;
  if (user.is_mj) return true;
  return Array.isArray(thread.members) && thread.members.includes(user.id);
}

function countUnread(data, thread, userId) {
  const key = userId + ':' + thread.id;
  const lastRead = (data.reads && data.reads[key]) || 0;
  let n = 0;
  for (const m of (data.messages || [])) {
    if (m.thread !== thread.id) continue;
    if (m.from_id === userId) continue;
    if ((m.timestamp || 0) > lastRead) n++;
  }
  return n;
}

// État typing volatil (RAM uniquement)
// _typing[threadId][userId] = { display, until_ts }
const _typing = Object.create(null);
const TYPING_TTL_MS = 4000;

function setTyping(threadId, userId, display) {
  if (!_typing[threadId]) _typing[threadId] = Object.create(null);
  _typing[threadId][userId] = { display: display || userId, until_ts: Date.now() + TYPING_TTL_MS };
}

function clearTyping(threadId, userId) {
  if (!_typing[threadId]) return;
  delete _typing[threadId][userId];
  if (Object.keys(_typing[threadId]).length === 0) delete _typing[threadId];
}

function getTypingList(threadId, excludeUserId) {
  const slot = _typing[threadId];
  if (!slot) return [];
  const now = Date.now();
  const out = [];
  for (const uid of Object.keys(slot)) {
    if (slot[uid].until_ts <= now) { delete slot[uid]; continue; }
    if (uid === excludeUserId) continue;
    out.push({ id: uid, display: slot[uid].display });
  }
  if (Object.keys(slot).length === 0) delete _typing[threadId];
  return out;
}

// ═════════════════════════════════════════════════════════
// ─────────────────────────────────────────────────────────
// PHASE 4 — Helpers IA PNJ
// ─────────────────────────────────────────────────────────
// ═════════════════════════════════════════════════════════

// ─── État volatil : auto-replies en attente (fenêtre d'annulation) ───
// _aiPending[persona_id] = { persona_name, channel, thread_id, scheduled_for, timer }
const _aiPending = Object.create(null);

// ─── Lookup persona ───
function getPersonaById(personaId) {
  if (!personaId) return null;
  const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
  return (data.personas || []).find(p => p.id === personaId) || null;
}

// Trouve un persona depuis un display_member { id:'npc:xxx', display:'Nom' }
function findPersonaForNpcMember(npcMember) {
  if (!npcMember) return null;
  const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
  const personas = data.personas || [];

  // Match par id derived (npc:slug → persona.id ou slug du name)
  if (npcMember.id && npcMember.id.startsWith('npc:')) {
    const idPart = npcMember.id.slice(4);
    const found = personas.find(p => {
      if (p.id === idPart) return true;
      const nameSlug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
      return nameSlug === idPart;
    });
    if (found) return found;
  }
  // Match par display name normalisé
  if (npcMember.display) {
    const norm = npcMember.display.toLowerCase().replace(/[^a-z0-9]/g, '');
    return personas.find(p =>
      p.name.toLowerCase().replace(/[^a-z0-9]/g, '') === norm) || null;
  }
  return null;
}

// Détecte les PNJ d'un thread (display_members type npc:)
function findThreadNpcMembers(thread) {
  if (!thread || !Array.isArray(thread.display_members)) return [];
  return thread.display_members.filter(dm => dm.id && dm.id.startsWith('npc:'));
}

// ─── Bootstrap : génère un persona à la volée pour un PNJ inconnu ───
async function bootstrapPersona(npcMember) {
  const apiKey = process.env.ANTHROPIC_API_KEY || '';
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY absente');

  const pName = npcMember.display || npcMember.id.replace(/^npc:/, '');
  const bootstrapPrompt =
    `Génère un persona JSON pour un PNJ nommé "${pName}" dans ${CAMPAIGN_CONFIG.settingBlurb}. ` +
    `Ton à privilégier : sombre, mystérieux, professionnel. ` +
    `Ne révèle JAMAIS être une IA. Sois 100% dans le personnage.\n\n` +
    `Réponds UNIQUEMENT avec un JSON valide (pas de markdown, pas d'explication), ` +
    `avec cette structure exacte :\n` +
    `{\n` +
    `  "name": "${name}",\n` +
    `  "email": "<email plausible@domaine.imp>",\n` +
    `  "system_prompt": "<prompt système détaillé en français, 200-400 mots, ` +
    `décrivant qui est ce PNJ, ses motivations cachées, son ton de voix, ses tics de langage, ` +
    `ce qu'il révèle vs cache, comment il parle aux PJ. Termine par des instructions concrètes ` +
    `sur le format : longueur de réponse, ponctuation, vocabulaire.>",\n` +
    `  "voice_hints": "<ton vocal en une phrase>",\n` +
    `  "temperature": 0.8\n` +
    `}`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 1500,
      system: 'Tu es un assistant qui génère des personas JSON pour un MJ de jeu de rôle. ' +
              'Tu réponds EXCLUSIVEMENT en JSON valide, sans markdown, sans commentaire.',
      messages: [{ role: 'user', content: bootstrapPrompt }],
    }),
  });
  const apiData = await response.json();
  if (!apiData.content || !apiData.content[0]) {
    throw new Error('Bootstrap API invalide : ' + JSON.stringify(apiData).slice(0, 200));
  }
  let text = apiData.content[0].text.trim();
  // Strip d'éventuels fences markdown
  text = text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```\s*$/i, '').trim();

  let parsed;
  try { parsed = JSON.parse(text); }
  catch (e) { throw new Error('JSON parse failed: ' + e.message); }

  // Sauvegarder
  const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
  if (!data.personas) data.personas = [];
  const personaId = name.toLowerCase().replace(/[^a-z0-9_\-]+/g, '-').slice(0, 40);
  const persona = {
    id: personaId,
    name: parsed.name || name,
    email: parsed.email || (personaId + '@unknown.imp'),
    mode: 'draft', // safer par défaut, MJ peut basculer en auto après
    model: 'claude-haiku-4-5-20251001',
    temperature: typeof parsed.temperature === 'number' ? parsed.temperature : 0.8,
    max_tokens: 350,
    system_prompt: parsed.system_prompt || ('Tu es ' + name + '. Reste dans le personnage.'),
    voice_hints: parsed.voice_hints || '',
    last_updated: Date.now(),
    auto_bootstrapped: true,
  };
  // Si déjà existe (race condition), ne pas écraser
  if (!data.personas.find(p => p.id === persona.id)) {
    data.personas.push(persona);
    saveJsonFile(RPOS_NPCS_FILE, data);
    console.log('[RPOS-AI] Persona bootstrap créé : ' + persona.name);
  }
  return persona;
}

// ─── Contexte chat : tout l'historique du thread, tronqué si > 8K tokens ───
function buildChatContext(thread, allMessages, persona) {
  const threadMsgs = (allMessages || [])
    .filter(m => m.thread === thread.id)
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

  const MAX_CHARS = 32000; // ~8K tokens
  let totalChars = 0;
  const reversed = threadMsgs.slice().reverse();
  const kept = [];
  for (const m of reversed) {
    const line = (m.from_display || '') + ': ' + (m.body || '') + '\n';
    if (totalChars + line.length > MAX_CHARS) break;
    kept.unshift(m);
    totalChars += line.length;
  }
  const truncated = kept.length < threadMsgs.length;

  const messages = [];
  if (truncated) {
    messages.push({
      role: 'user',
      content: '[CONTEXTE TRONQUÉ — ' + (threadMsgs.length - kept.length) +
               ' messages plus anciens omis pour économie de tokens]',
    });
  }
  for (const m of kept) {
    const isSelf =
      (persona.email && m.from === persona.email) ||
      (m.from_display === persona.name);
    messages.push({
      role: isSelf ? 'assistant' : 'user',
      content: isSelf ? (m.body || '') : ((m.from_display || 'Inconnu') + ': ' + (m.body || '')),
    });
  }

  // Claude exige que le dernier message soit role='user'
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    messages.push({ role: 'user', content: '(Réponds à la dernière interaction.)' });
  }
  return messages;
}

// ─── Contexte mail ───
function buildMailContext(originalMail, persona) {
  const senderLabel = originalMail.from_display || originalMail.from || 'Expéditeur inconnu';
  const userMsg =
    'Tu as reçu cet email de ' + senderLabel + ' :\n\n' +
    'Sujet : ' + (originalMail.subject || '(sans sujet)') + '\n\n' +
    (originalMail.body || '') + '\n\n' +
    'Rédige une réponse courte (3-8 lignes), fidèle à ton personnage. ' +
    'Ne mets PAS d\'en-tête "À:/De:/Sujet:" — uniquement le corps du message. ' +
    'Tu peux signer en bas si c\'est cohérent avec ton personnage.';
  return [{ role: 'user', content: userMsg }];
}

// ─── Appel API Anthropic — génération de la réponse ───
async function generateNpcReply(persona, threadOrMail, allMessages, channel) {
  const apiKey = process.env.ANTHROPIC_API_KEY || '';
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY absente');

  const messages = (channel === 'chat')
    ? buildChatContext(threadOrMail, allMessages, persona)
    : buildMailContext(threadOrMail, persona);

  const systemPrompt =
    persona.system_prompt +
    '\n\n[CONTEXTE TECHNIQUE : tu réponds à un message dans une app de messagerie fictive (' +
    (channel === 'chat' ? 'chat instantané' : 'email') + '). ' +
    'Reste 100% dans le personnage. Ne mentionne JAMAIS être une IA. ' +
    'Ne casse JAMAIS le quatrième mur.]';

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: persona.model || 'claude-haiku-4-5-20251001',
      max_tokens: persona.max_tokens || 350,
      temperature: typeof persona.temperature === 'number' ? persona.temperature : 0.8,
      system: systemPrompt,
      messages: messages,
    }),
  });
  const apiData = await response.json();
  if (!apiData.content || !apiData.content[0] || !apiData.content[0].text) {
    throw new Error('Réponse API invalide : ' + JSON.stringify(apiData).slice(0, 200));
  }
  return apiData.content[0].text.trim();
}

// ─── Post un msg PNJ dans un thread chat ───
function postNpcChatMessage(threadId, persona, text) {
  const data = ensureFile(RPOS_CHAT_FILE, { threads: [], messages: [], reads: {} });
  const thread = (data.threads || []).find(t => t.id === threadId);
  if (!thread) return false;
  if (!text || !text.trim()) return false;

  const msg = {
    id: genId('cmsg'),
    thread: thread.id,
    from: persona.email || ('npc@' + persona.id),
    from_display: persona.name,
    from_id: null,
    body: text.trim().slice(0, 4000),
    timestamp: Date.now(),
    kind: 'npc',
    ia_generated: true,
  };
  if (!data.messages) data.messages = [];
  data.messages.push(msg);
  thread.last_ts = msg.timestamp;
  thread.last_preview = msg.body.slice(0, 80);
  saveJsonFile(RPOS_CHAT_FILE, data);
  notifyChannel('chat');
  return true;
}

// ─── Post un mail PNJ en réponse à un mail PJ ───
function postNpcMail(originalMail, persona, text) {
  const data = ensureFile(RPOS_MAIL_FILE, { messages: [] });
  if (!data.messages) data.messages = [];

  let recipients = [];
  if (originalMail.sent_by && originalMail.sent_by !== 'mj') {
    recipients.push(originalMail.sent_by);
  }
  if (originalMail.from_id && !recipients.includes(originalMail.from_id)) {
    recipients.push(originalMail.from_id);
  }
  // Fallback : destinataires originaux moins les PNJ
  if (recipients.length === 0) {
    recipients = (originalMail.to || []).filter(x => x && !String(x).startsWith('npc:'));
  }

  const subject = originalMail.subject && originalMail.subject.toLowerCase().indexOf('re:') === 0
    ? originalMail.subject
    : 'Re: ' + (originalMail.subject || '(sans sujet)');

  const msg = {
    id: genId('mail'),
    from: persona.email || ('npc@' + persona.id),
    from_display: persona.name,
    from_id: null,
    to: recipients,
    cc: [],
    subject: subject,
    body: text.trim().slice(0, 8000),
    attachments: [],
    timestamp: Date.now(),
    read_by: [],
    sent_by: 'mj',
    sent_by_mj: true,
    ia_generated: true,
    in_reply_to: originalMail.id,
  };
  data.messages.push(msg);
  saveJsonFile(RPOS_MAIL_FILE, data);
  notifyChannel('mail');
  return true;
}

// ─── Stocke un brouillon en attente d'approbation ───
function storeDraft(persona, text, channel, contextRef) {
  const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
  if (!data.drafts) data.drafts = [];
  const draft = {
    id: genId('draft'),
    persona: { id: persona.id, name: persona.name, email: persona.email, portrait: portraitFor(persona.name) },
    body: text,
    channel: channel,
    thread_id: channel === 'chat' ? contextRef.id : null,
    thread_title: channel === 'chat' ? (contextRef.title || null) : null,
    thread_members: channel === 'chat' ? (contextRef.display_members || []) : null,
    original_mail: channel === 'mail' ? contextRef : null,
    created_ts: Date.now(),
  };
  data.drafts.push(draft);
  saveJsonFile(RPOS_NPCS_FILE, data);
  return draft;
}

// ═════════════════════════════════════════════════════════
// HOOK CHAT — appelé depuis /rpos/chat/:thread/send
// ═════════════════════════════════════════════════════════
function triggerNpcChatReply(thread, lastMessage, sender) {
  if (!thread || thread.kind !== 'npc') return;
  if (sender.is_mj) return; // pas de boucle si MJ poste en impersonate
  if (lastMessage.kind === 'npc') return;

  const npcMembers = findThreadNpcMembers(thread);
  if (npcMembers.length === 0) return;

  // Async pour chaque PNJ
  for (const npcMember of npcMembers) {
    // (async wrapper — pas d'attente côté response)
    (async () => {
      try {
        let persona = findPersonaForNpcMember(npcMember);

        // BOOTSTRAP : pas de persona ? on en génère un automatiquement
        if (!persona) {
          try {
            persona = await bootstrapPersona(npcMember);
          } catch (e) {
            console.error('[RPOS-AI] bootstrap échoué pour ' + npcMember.display + ' :', e.message);
            return;
          }
        }
        if (!persona || persona.mode === 'off') return;
        if (_aiPending[persona.id]) return; // pas de doublon

        scheduleAiReply(persona, 'chat', thread, lastMessage);
      } catch (e) {
        console.error('[RPOS-AI] triggerNpcChatReply:', e.message);
      }
    })();
  }
}

// ═════════════════════════════════════════════════════════
// HOOK MAIL — appelé depuis /rpos/mail/send
// ═════════════════════════════════════════════════════════
function triggerNpcMailReply(mail, sender) {
  if (sender.is_mj) return;

  const data = ensureFile(RPOS_NPCS_FILE, { personas: [], drafts: [] });
  const personas = data.personas || [];

  // Pour chaque destinataire to+cc, voir s'il matche un persona par email
  const allRecipients = (mail.to || []).concat(mail.cc || []);
  for (const r of allRecipients) {
    if (!r) continue;
    const rStr = String(r).toLowerCase();
    const persona = personas.find(p => p.email && p.email.toLowerCase() === rStr);
    if (!persona || persona.mode === 'off') continue;
    if (_aiPending[persona.id]) continue;

    scheduleAiReply(persona, 'mail', mail, mail);
  }
  // Note : le bootstrap mail nécessite un email connu. Pas de bootstrap auto
  // sur destinataire inconnu pour éviter de générer des persona depuis
  // n'importe quelle adresse.
}

// ─── Programme une réponse IA (auto ou draft) ───
function scheduleAiReply(persona, channel, contextRef, lastMessage) {
  if (persona.mode === 'auto') {
    const delayMs = (channel === 'chat')
      ? (3000 + Math.floor(Math.random() * 8000))    // chat : 3-11s
      : (5000 + Math.floor(Math.random() * 15000));  // mail : 5-20s

    _aiPending[persona.id] = {
      persona_name: persona.name,
      channel: channel,
      thread_id: (channel === 'chat') ? contextRef.id : null,
      scheduled_for: Date.now() + delayMs,
      timer: setTimeout(async () => {
        try {
          if (channel === 'chat') {
            const chatData = ensureFile(RPOS_CHAT_FILE, { threads: [], messages: [], reads: {} });
            const text = await generateNpcReply(persona, contextRef, chatData.messages, 'chat');
            postNpcChatMessage(contextRef.id, persona, text);
          } else {
            const text = await generateNpcReply(persona, contextRef, [], 'mail');
            postNpcMail(contextRef, persona, text);
          }
        } catch (e) {
          console.error('[RPOS-AI] auto ' + channel + ' reply failed:', e.message);
        } finally {
          delete _aiPending[persona.id];
          notifyChannel(channel);
        }
      }, delayMs),
    };
    notifyChannel(channel); // notif MJ de la pending
  } else if (persona.mode === 'draft') {
    (async () => {
      try {
        let text;
        if (channel === 'chat') {
          const chatData = ensureFile(RPOS_CHAT_FILE, { threads: [], messages: [], reads: {} });
          text = await generateNpcReply(persona, contextRef, chatData.messages, 'chat');
        } else {
          text = await generateNpcReply(persona, contextRef, [], 'mail');
        }
        storeDraft(persona, text, channel, contextRef);
        notifyChannel(channel);
      } catch (e) {
        console.error('[RPOS-AI] draft ' + channel + ' reply failed:', e.message);
      }
    })();
  }
}

// Résolution du token en objet utilisateur, SANS agir comme middleware —
// utilisée par server.js pour monter rpos_chat.js (voir requireToken
// ci-dessus pour la version middleware, logique de résolution identique).
function getUserFromReq(req) {
  const token = req.headers['x-rpos-token'] || req.query.token;
  if (!token) return null;
  const user = PJ_TOKENS[token];
  if (!user) return null;
  return { token: token, ...user };
}

module.exports = { mount: mount, PJ_TOKENS: PJ_TOKENS, getUserFromReq: getUserFromReq, triggerNpcChatReply: triggerNpcChatReply };
