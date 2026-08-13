// ============================================================
// Module ANTINET — Phase A : CRUD + stockage + backlinks
// FARHOLD OS
// Pattern additif : ne modifie aucune route existante.
// Stockage : /data/antinet_notes.json (array de fiches atomiques)
// ============================================================

// IMPORTANT : loadJsonFile/saveJsonFile de server.js attendent un chemin
// COMPLET (cf. VOTES_FILE = '/data/votes.json'), pas juste un nom de fichier.
const fs = require('fs');
const NOTES_FILE = '/data/antinet_notes.json';
const BOARD_FILE = '/data/antinet_board.json';
const VIEWS_FILE = '/data/antinet_views.json';

// ── GATE MJ (additif) ───────────────────────────────────────────
// L'Antinet contient les secrets de campagne complets (arcs narratifs,
// factions, révélations à venir...). Sans ce gate, /api/antinet/* serait accessible
// SANS AUTHENTIFICATION à quiconque sur le réseau Tailscale — un PJ
// curieux pourrait lire tout le dossier secret en un simple GET.
//
// Réutilise le MÊME token MJ que RPOS — lu directement depuis
// /data/campaign_config.json (voir server/rpos_routes.js pour le même
// chargement) plutôt que dupliqué en dur ici, pour éviter que les deux
// copies divergent quand le token est régénéré.
const CAMPAIGN_CONFIG_FILE = '/data/campaign_config.json';

function loadMjToken() {
  try {
    if (fs.existsSync(CAMPAIGN_CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CAMPAIGN_CONFIG_FILE, 'utf8'));
      const entry = Object.entries(cfg.pjTokens || {}).find(([, u]) => u.is_mj);
      if (entry) return entry[0];
    }
  } catch (e) {
    console.error('[antinet] Failed to load MJ token from ' + CAMPAIGN_CONFIG_FILE + ':', e.message);
  }
  console.warn('[antinet] No MJ token found in campaign config — using demo fallback token.');
  return 'DEMO-TOKEN-MJ';
}

const MJ_TOKEN = loadMjToken();

function requireMjToken(req, res, next) {
  const token = req.get('X-MJ-Token') || req.query.token ||
                (req.body && req.body._token);
  if (token !== MJ_TOKEN) {
    return res.status(401).json({ ok: false, error: 'Accès MJ requis' });
  }
  next();
}

function genId(notes) {
  let maxNum = 0;
  for (const n of notes) {
    const m = /^n(\d+)$/.exec(n.id || '');
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  return 'n' + String(maxNum + 1).padStart(4, '0');
}

/**
 * Résout les liens [[Titre]] présents dans le contenu d'une fiche
 * en IDs de fiches existantes (comparaison insensible à la casse).
 * Renvoie la liste d'IDs trouvés (sans doublons), ignore les titres
 * qui ne correspondent à aucune fiche.
 */
function resolveWikiLinks(contenu, notes) {
  if (!contenu) return [];
  const found = new Set();
  const re = /\[\[([^\]]+)\]\]/g;
  let match;
  while ((match = re.exec(contenu)) !== null) {
    const titre = match[1].trim().toLowerCase();
    const cible = notes.find(n => (n.titre || '').trim().toLowerCase() === titre);
    if (cible) found.add(cible.id);
  }
  return Array.from(found);
}

function registerAntinetRoutes(app, { loadJsonFile, saveJsonFile }) {

  // ---- GET /api/antinet/notes — liste + filtres optionnels ----
  // Query params : ?type=npc|lieu|lore|thread  ?tag=exemple-faction  ?q=texte
  app.get('/api/antinet/notes', requireMjToken, (req, res) => {
    try {
      const notes = loadJsonFile(NOTES_FILE, []);
      let result = notes;
      const { type, tag, q } = req.query;
      if (type) result = result.filter(n => n.type === type);
      if (tag) result = result.filter(n => (n.tags || []).includes(tag));
      if (q) {
        const needle = String(q).toLowerCase();
        result = result.filter(n =>
          (n.titre || '').toLowerCase().includes(needle) ||
          (n.contenu || '').toLowerCase().includes(needle) ||
          (n.tags || []).some(t => t.toLowerCase().includes(needle))
        );
      }
      result = [...result].sort((a, b) => (b.modifie || '').localeCompare(a.modifie || ''));
      res.json({ ok: true, count: result.length, notes: result });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- GET /api/antinet/notes/:id ----
  app.get('/api/antinet/notes/:id', requireMjToken, (req, res) => {
    const notes = loadJsonFile(NOTES_FILE, []);
    const note = notes.find(n => n.id === req.params.id);
    if (!note) return res.status(404).json({ ok: false, error: 'Fiche introuvable' });
    res.json({ ok: true, note });
  });

  // ---- GET /api/antinet/backlinks/:id — qui pointe vers cette fiche ----
  app.get('/api/antinet/backlinks/:id', requireMjToken, (req, res) => {
    const notes = loadJsonFile(NOTES_FILE, []);
    const backlinks = notes
      .filter(n => (n.liens || []).includes(req.params.id))
      .map(n => ({ id: n.id, titre: n.titre, type: n.type }));
    res.json({ ok: true, backlinks });
  });

  // ---- GET /api/antinet/tags — liste de tous les tags utilisés ----
  app.get('/api/antinet/tags', requireMjToken, (req, res) => {
    const notes = loadJsonFile(NOTES_FILE, []);
    const tags = new Set();
    notes.forEach(n => (n.tags || []).forEach(t => tags.add(t)));
    res.json({ ok: true, tags: Array.from(tags).sort() });
  });

  // ---- POST /api/antinet/notes — création ----
  app.post('/api/antinet/notes', requireMjToken, (req, res) => {
    try {
      const notes = loadJsonFile(NOTES_FILE, []);
      const { titre, type, contenu, tags } = req.body;
      if (!titre || !titre.trim()) {
        return res.status(400).json({ ok: false, error: 'Titre requis' });
      }
      const now = new Date().toISOString();
      const liensAuto = resolveWikiLinks(contenu, notes);
      const note = {
        id: genId(notes),
        titre: titre.trim(),
        type: type || 'note',
        contenu: contenu || '',
        tags: Array.isArray(tags) ? tags : [],
        liens: liensAuto,
        cree: now,
        modifie: now
      };
      notes.push(note);
      saveJsonFile(NOTES_FILE, notes);
      res.json({ ok: true, note });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- PUT /api/antinet/notes/:id — édition ----
  app.put('/api/antinet/notes/:id', requireMjToken, (req, res) => {
    try {
      const notes = loadJsonFile(NOTES_FILE, []);
      const idx = notes.findIndex(n => n.id === req.params.id);
      if (idx === -1) return res.status(404).json({ ok: false, error: 'Fiche introuvable' });

      const { titre, type, contenu, tags } = req.body;
      const note = notes[idx];
      if (titre !== undefined && titre.trim()) note.titre = titre.trim();
      if (type !== undefined) note.type = type;
      if (contenu !== undefined) note.contenu = contenu;
      if (tags !== undefined) note.tags = Array.isArray(tags) ? tags : note.tags;

      note.liens = resolveWikiLinks(note.contenu, notes);
      note.modifie = new Date().toISOString();

      notes[idx] = note;
      saveJsonFile(NOTES_FILE, notes);
      res.json({ ok: true, note });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- DELETE /api/antinet/notes/:id ----
  app.delete('/api/antinet/notes/:id', requireMjToken, (req, res) => {
    try {
      const notes = loadJsonFile(NOTES_FILE, []);
      const idx = notes.findIndex(n => n.id === req.params.id);
      if (idx === -1) return res.status(404).json({ ok: false, error: 'Fiche introuvable' });
      const [removed] = notes.splice(idx, 1);
      saveJsonFile(NOTES_FILE, notes);
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- POST /api/antinet/log — mise à jour ADDITIVE d'une fiche (ne jamais écraser) ----
  app.post('/api/antinet/log', requireMjToken, (req, res) => {
    try {
      const { titre, logLine, type, tags } = req.body;
      if (!titre || !logLine) {
        return res.status(400).json({ ok: false, error: 'titre et logLine requis' });
      }
      const { appendLogToNote } = createHelpers({ loadJsonFile, saveJsonFile });
      const note = appendLogToNote(titre, logLine, { type, tags });
      res.json({ ok: true, note });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- GET /api/antinet/board — état du tableau d'enquête (persistant) ----
  app.get('/api/antinet/board', requireMjToken, (req, res) => {
    try {
      const board = loadJsonFile(BOARD_FILE, { positions: {}, connections: [] });
      res.json({ ok: true, board });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- PUT /api/antinet/board — sauvegarde de l'état complet (positions + fils) ----
  app.put('/api/antinet/board', requireMjToken, (req, res) => {
    try {
      const { positions, connections } = req.body;
      const board = {
        positions: positions && typeof positions === 'object' ? positions : {},
        connections: Array.isArray(connections) ? connections : [],
        modifie: new Date().toISOString()
      };
      saveJsonFile(BOARD_FILE, board);
      res.json({ ok: true, board });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ── VUES SAUVEGARDÉES (Lot 4) — filtres épinglés, léger et générique ──
  // Une vue = { id, nom, q, type, tag }. Rejouée en réglant les 3 champs
  // de filtre existants (#search/#filterType/#filterTag) puis loadNotes().
  function genViewId(views) {
    let maxNum = 0;
    for (const v of views) {
      const m = /^v(\d+)$/.exec(v.id || '');
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    return 'v' + String(maxNum + 1).padStart(4, '0');
  }

  // ---- GET /api/antinet/views ----
  app.get('/api/antinet/views', requireMjToken, (req, res) => {
    try {
      const views = loadJsonFile(VIEWS_FILE, []);
      res.json({ ok: true, views });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- POST /api/antinet/views — créer une vue ----
  app.post('/api/antinet/views', requireMjToken, (req, res) => {
    try {
      const views = loadJsonFile(VIEWS_FILE, []);
      const { nom, q, type, tag } = req.body;
      if (!nom || !nom.trim()) {
        return res.status(400).json({ ok: false, error: 'Nom requis' });
      }
      const view = {
        id: genViewId(views),
        nom: nom.trim(),
        q: q || '', type: type || '', tag: tag || '',
        cree: new Date().toISOString()
      };
      views.push(view);
      saveJsonFile(VIEWS_FILE, views);
      res.json({ ok: true, view });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ---- DELETE /api/antinet/views/:id ----
  app.delete('/api/antinet/views/:id', requireMjToken, (req, res) => {
    try {
      const views = loadJsonFile(VIEWS_FILE, []);
      const idx = views.findIndex(v => v.id === req.params.id);
      if (idx === -1) return res.status(404).json({ ok: false, error: 'Vue introuvable' });
      const [removed] = views.splice(idx, 1);
      saveJsonFile(VIEWS_FILE, views);
      res.json({ ok: true, removed });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ── SUGGESTIONS DE FICHES LIÉES PAR IA (Lot 5) ──────────────────
  // Sur clic uniquement (jamais automatique) : envoie la fiche en cours
  // d'écriture + un catalogue compact des fiches existantes à Claude
  // Haiku, qui renvoie les rapprochements pertinents. Défensif : toute
  // suggestion qui ne correspond pas à une VRAIE fiche du catalogue est
  // silencieusement écartée (jamais de faux [[lien]] halluciné).
  app.post('/api/antinet/suggest-links', requireMjToken, async (req, res) => {
    try {
      const { titre, contenu, excludeId } = req.body;
      if (!contenu || !contenu.trim()) {
        return res.json({ ok: true, suggestions: [] }); // rien à analyser
      }
      if (!process.env.ANTHROPIC_API_KEY) {
        return res.status(503).json({ ok: false, error: 'Clé ANTHROPIC_API_KEY absente du conteneur.' });
      }

      const notes = loadJsonFile(NOTES_FILE, []);
      const candidates = notes.filter(n => n.id !== excludeId).slice(0, 60);
      if (candidates.length === 0) return res.json({ ok: true, suggestions: [] });

      const catalogue = candidates.map(n =>
        `- [${n.id}] "${n.titre}" (${n.type}) : ${(n.contenu || '').replace(/\s+/g, ' ').slice(0, 90)}`
      ).join('\n');

      const systemPrompt =
        "Tu aides un MJ de jeu de rôle (Traveller) à relier ses notes de campagne. " +
        "On te donne une fiche en cours d'écriture et un catalogue de fiches existantes. " +
        "Réponds UNIQUEMENT avec un tableau JSON (pas de texte autour, pas de markdown, " +
        "pas de balises de code) listant les fiches du catalogue vraiment pertinentes à " +
        'lier, au format : [{"id":"n0001","raison":"courte justification en 6 mots max"}]. ' +
        "Maximum 5 suggestions. Si rien n'est pertinent, réponds []. " +
        "Ne suggère JAMAIS un id absent du catalogue fourni.";

      const userMsg =
        `FICHE EN COURS :\nTitre : ${titre || '(sans titre)'}\nContenu : ${contenu.slice(0, 1500)}\n\n` +
        `CATALOGUE DES FICHES EXISTANTES :\n${catalogue}`;

      const aiRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 500,
          system: systemPrompt,
          messages: [{ role: 'user', content: userMsg }]
        })
      });

      if (!aiRes.ok) {
        return res.status(502).json({ ok: false, error: 'Erreur API Claude (' + aiRes.status + ')' });
      }
      const aiJson = await aiRes.json();
      const textBlock = (aiJson.content || []).find(b => b.type === 'text');
      let parsed = [];
      try {
        const cleaned = (textBlock ? textBlock.text : '[]').replace(/```json|```/g, '').trim();
        parsed = JSON.parse(cleaned);
      } catch (e) { parsed = []; }

      const byId = new Map(candidates.map(n => [n.id, n]));
      const suggestions = (Array.isArray(parsed) ? parsed : [])
        .filter(s => s && typeof s.id === 'string' && byId.has(s.id))
        .slice(0, 5)
        .map(s => ({
          id: s.id, titre: byId.get(s.id).titre, type: byId.get(s.id).type,
          raison: String(s.raison || '').slice(0, 80)
        }));

      res.json({ ok: true, suggestions });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // ── FICHES DE BASE (additif) — bouton "🌱 Fiches de base" de l'UI ──
  // Même logique et mêmes données que le script CLI seed_antinet.js
  // (voir antinet_seed_data.js, source unique) — idempotent : relançable
  // sans risque, jamais d'écrasement d'une fiche existante.
  app.post('/api/antinet/seed-basics', requireMjToken, (req, res) => {
    try {
      const { applySeed } = require('./antinet_seed_data');
      const notes = loadJsonFile(NOTES_FILE, []);
      const result = applySeed(notes);
      saveJsonFile(NOTES_FILE, notes);
      res.json({ ok: true, added: result.added, total: result.total, notesCount: result.notesCount });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });
}

function createHelpers({ loadJsonFile, saveJsonFile }) {
  function findByTitle(notes, titre) {
    return notes.find(n => (n.titre || '').trim().toLowerCase() === titre.trim().toLowerCase());
  }
  function findByTag(notes, tag) {
    return notes.find(n => (n.tags || []).includes(tag));
  }

  function appendEntryToNote(notes, note, titreSiCreation, logLine, opts) {
    const dateStr = new Date().toISOString().slice(0, 10);
    const entry = `\n\n---\n📌 *Mise à jour auto (${dateStr})* : ${logLine}`;
    if (note) {
      note.contenu = (note.contenu || '') + entry;
    } else {
      note = {
        id: genId(notes),
        titre: titreSiCreation,
        type: opts.type || 'thread',
        contenu: entry.trim(),
        tags: opts.tags || [],
        liens: [],
        cree: new Date().toISOString(),
        modifie: new Date().toISOString()
      };
      notes.push(note);
    }
    note.liens = resolveWikiLinks(note.contenu, notes);
    note.modifie = new Date().toISOString();
    return note;
  }

  function appendLogToNote(titre, logLine, opts = {}) {
    const notes = loadJsonFile(NOTES_FILE, []);
    const note = appendEntryToNote(notes, findByTitle(notes, titre), titre, logLine, opts);
    if (!notes.includes(note)) notes.push(note);
    saveJsonFile(NOTES_FILE, notes);
    return note;
  }

  function appendLogByTag(tag, logLine, opts = {}) {
    const notes = loadJsonFile(NOTES_FILE, []);
    const existing = findByTag(notes, tag);
    const titreSiCreation = opts.titreSiCreation || tag;
    const tagsFinal = existing ? existing.tags : Array.from(new Set([tag, ...(opts.tags || [])]));
    const note = appendEntryToNote(notes, existing, titreSiCreation, logLine, { ...opts, tags: tagsFinal });
    if (!notes.includes(note)) notes.push(note);
    saveJsonFile(NOTES_FILE, notes);
    return note;
  }

  return { appendLogToNote, appendLogByTag };
}

module.exports = registerAntinetRoutes;
module.exports.createHelpers = createHelpers;
