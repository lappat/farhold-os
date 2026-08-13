const express = require('express')
const fs = require('fs')
const path = require('path')
const app = express()

const STATE_FILE   = '/data/state.json'
const PORT         = 3000

// ════════════════════════════════════════════════
// CAMPAIGN NARRATIVE CONFIG — loaded once, shared by every route/generator
// below that needs the PC roster, faction list, or revelation tracker.
// Kept outside the public engine repo (see .gitignore) — this is your
// campaign's actual content, not engine code.
//
// Expected /data/campaign_narrative.json shape (all keys optional —
// missing keys fall back to the small demo set below):
//   {
//     "pjIds": ["alice", "bob", ...],
//     "pjRoster": { "alice": { "nom": "Alice", "role": "...", "arc": "..." }, ... },
//     "factions": [ { "id": "faction-a", "name": "Faction A" }, ... ],
//     "revelations": [ { "id": "r01", "text": "...", "ch": "Ch.1" }, ... ]
//   }
// ════════════════════════════════════════════════
const CAMPAIGN_NARRATIVE_FILE = '/data/campaign_narrative.json'

function loadCampaignNarrative() {
  const demo = {
    pjIds: ['alice', 'bob', 'corin', 'selene', 'finn'],
    pjRoster: {
      alice:  { nom: 'Alice',        role: 'PC — role TBD', arc: 'Arc narratif à définir.' },
      bob:    { nom: 'Bob',          role: 'PC — role TBD', arc: 'Arc narratif à définir.' },
      corin:  { nom: 'Corin',        role: 'PC — role TBD', arc: 'Arc narratif à définir.' },
      selene: { nom: 'Selene',       role: 'PC — role TBD', arc: 'Arc narratif à définir.' },
      finn:   { nom: 'Finn',         role: 'PC — role TBD', arc: 'Arc narratif à définir.' },
    },
    factions: [
      { id: 'faction-a', name: 'Faction A' },
      { id: 'faction-b', name: 'Faction B' },
    ],
    revelations: [
      { id: 'r01', text: 'Première révélation (exemple)', ch: 'Ch.1' },
      { id: 'r02', text: 'Deuxième révélation (exemple)', ch: 'Ch.2' },
    ],
    // Short setting description injected into AI prompts (NPC generator,
    // session recap, etc.) so generated content fits your campaign.
    settingBlurb: 'une campagne de science-fiction spatiale (règles Mongoose Traveller 2e ou équivalent)',
    // Optional: a recurring NPC/entity that sends private "confidence"
    // whispers to a PC (FEATURE #8). Leave name empty to disable the
    // flavor text and use a neutral fallback persona instead.
    confidant: {
      name: '',
      systemPrompt: "Tu es un narrateur qui chuchote en privé à un PJ — voix posée, lente, phrases courtes. Maximum 3-4 phrases. Pas de salutation. Français naturel. Le ton : intime, chargé, jamais menaçant ouvertement.",
    },
  }
  try {
    if (fs.existsSync(CAMPAIGN_NARRATIVE_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CAMPAIGN_NARRATIVE_FILE, 'utf8'))
      return Object.assign({}, demo, cfg)
    }
  } catch (e) {
    console.error('[server] Failed to load ' + CAMPAIGN_NARRATIVE_FILE + ', using demo narrative:', e.message)
  }
  console.warn('[server] No campaign narrative found at ' + CAMPAIGN_NARRATIVE_FILE + ' — booting with demo content. Create that file with your own campaign before real play.')
  return demo
}

const CAMPAIGN_NARRATIVE = loadCampaignNarrative()

app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true, limit: '10mb' }))
app.use(function(req, res, next) {
  res.header('Access-Control-Allow-Origin', '*')
  res.header('Access-Control-Allow-Methods', 'GET, POST')
  res.header('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.sendStatus(200)
  next()
})

// ════════════════════════════════════════════════
// ANTINET — notes de campagne liées (voir /server/antinet_routes.js)
// registerAntinetRoutes() est hoisté avec loadJsonFile/saveJsonFile plus bas.
// ════════════════════════════════════════════════
const registerAntinetRoutes = require('./antinet_routes')
registerAntinetRoutes(app, { loadJsonFile, saveJsonFile })
const antinetHelpers = registerAntinetRoutes.createHelpers({ loadJsonFile, saveJsonFile })

// ════════════════════════════════════════════════
// STATE JSON
// ════════════════════════════════════════════════
function loadState() {
  try {
    if (fs.existsSync(STATE_FILE))
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch(e) { console.error('loadState:', e.message) }
  return {}
}

function saveState(data) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch(e) { console.error('saveState:', e.message); return false }
}

// ════════════════════════════════════════════════
// SAVE QUEUE — évite les races read-modify-write
// Chaque mutation (clé, valeur) est sérialisée pour qu'une opération
// finisse avant qu'une autre démarre. Évite que 2 POST simultanés
// s'écrasent mutuellement (un load, un autre load, save, save = perte).
// ════════════════════════════════════════════════
var _saveQueue = Promise.resolve()
function enqueueSave(mutator) {
  _saveQueue = _saveQueue.then(function() {
    return new Promise(function(resolve) {
      try {
        var all = loadState()
        var result = mutator(all)  // mutator modifie `all` en place et retourne un payload réponse
        var ok = saveState(all)
        resolve({ ok: ok, payload: result, all: all })
      } catch(e) {
        console.error('enqueueSave error:', e.message)
        resolve({ ok: false, payload: null, error: e.message })
      }
    })
  })
  return _saveQueue
}

// ════════════════════════════════════════════════
// ROUTES API
// ════════════════════════════════════════════════

// GET /state/:key
app.get('/state/:key', function(req, res) {
  const all = loadState()
  const key = req.params.key
  res.json({ ok:true, key, data: all[key] || null, ts: all[key+'_ts'] || 0 })
})

// POST /state/:key
// Utilise la queue de save pour éviter les races read-modify-write quand plusieurs clients postent en parallèle
app.post('/state/:key', function(req, res) {
  const key = req.params.key
  const newData = req.body.data
  enqueueSave(function(all) {
    all[key] = newData
    all[key+'_ts'] = Date.now()
    return { ts: all[key+'_ts'] }
  }).then(function(r) {
    if (r.ok) res.json({ ok:true, key:key, ts: r.payload.ts })
    else res.status(500).json({ ok:false, error: r.error || 'Erreur écriture state' })
  })
})


// ════════════════════════════════════════════════
// MANIFESTE DES AVENTURES (Phase 4 + 6)
// ════════════════════════════════════════════════
// Le manifeste est un fichier indépendant de state.json. Il décrit toutes
// les aventures de la campagne, l'aventure en focus, et leur statut
// (active / preparee / terminee / archivee).
//
// Statuts canoniques (français) :
//   - active    : aventure en cours, utilisable comme focus
//   - preparee  : prête à jouer mais pas encore démarrée, utilisable comme focus
//   - terminee  : finie côté narratif, plus utilisable comme focus
//   - archivee  : retirée de la vue principale (Phase 6), accessible via onglet Archives
//
// Chaque écriture crée un backup horodaté (.bak.YYYYMMDD-HHMMSS) à côté du fichier.
// Une queue de save dédiée évite les races read-modify-write entre routes.
// ════════════════════════════════════════════════

const MANIFEST_FILE = '/data/missions_manifest.json'
const STATUTS_VALIDES = ['active', 'preparee', 'terminee', 'archivee']
const STATUTS_FOCUSABLES = ['active', 'preparee']  // statuts éligibles pour devenir focus

function loadManifest() {
  try {
    if (fs.existsSync(MANIFEST_FILE))
      return JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'))
  } catch(e) { console.error('loadManifest:', e.message) }
  return null  // null = absent ou illisible (différent de {} pour distinguer du state)
}

function backupManifest() {
  try {
    if (!fs.existsSync(MANIFEST_FILE)) return null
    const d = new Date()
    // Format: YYYYMMDD-HHMMSS-mmm (millisecondes incluses pour éviter
    // les collisions intra-seconde si plusieurs écritures rapides)
    const stamp = d.getFullYear() +
                  pad(d.getMonth()+1) + pad(d.getDate()) + '-' +
                  pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '-' +
                  String(d.getMilliseconds()).padStart(3, '0')
    const bakPath = MANIFEST_FILE + '.bak.' + stamp
    fs.copyFileSync(MANIFEST_FILE, bakPath)
    // Rotation (additif) : conserve les 10 backups les plus récents,
    // supprime le surplus pour éviter l'accumulation dans /data.
    try {
      const dir = path.dirname(MANIFEST_FILE)
      const base = path.basename(MANIFEST_FILE) + '.bak.'
      const baks = fs.readdirSync(dir)
        .filter(function(f) { return f.indexOf(base) === 0 })
        .sort()   // le stamp YYYYMMDD-HHMMSS-mmm trie chronologiquement
      const surplus = baks.slice(0, Math.max(0, baks.length - 10))
      surplus.forEach(function(f) {
        try { fs.unlinkSync(path.join(dir, f)) } catch(e) {}
      })
      if (surplus.length) console.log('[manifest] rotation: ' + surplus.length + ' ancien(s) .bak supprimé(s)')
    } catch(e) { console.error('rotation .bak:', e.message) }
    return bakPath
  } catch(e) { console.error('backupManifest:', e.message); return null }
}

function saveManifest(data) {
  try {
    fs.mkdirSync(path.dirname(MANIFEST_FILE), { recursive: true })
    fs.writeFileSync(MANIFEST_FILE, JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch(e) { console.error('saveManifest:', e.message); return false }
}

// Queue de save dédiée au manifeste (séparée de state.json pour ne pas
// se bloquer mutuellement, mais même pattern de sérialisation).
var _manifestQueue = Promise.resolve()
function enqueueManifestSave(mutator) {
  _manifestQueue = _manifestQueue.then(function() {
    return new Promise(function(resolve) {
      try {
        var manifest = loadManifest()
        if (!manifest) {
          resolve({ ok: false, error: 'manifeste introuvable ou corrompu', code: 500 })
          return
        }
        var result = mutator(manifest)
        // Si le mutator a renvoyé un objet d'erreur métier, on n'écrit rien
        if (result && result._error) {
          resolve({ ok: false, error: result._error, code: result._code || 400 })
          return
        }
        var bak = backupManifest()
        var ok = saveManifest(manifest)
        resolve({ ok: ok, payload: result, manifest: manifest, backup: bak })
      } catch(e) {
        console.error('enqueueManifestSave error:', e.message)
        resolve({ ok: false, error: e.message, code: 500 })
      }
    })
  })
  return _manifestQueue
}

// Trouve la prochaine mission éligible au focus (active prioritaire, puis preparee).
// Exclut un id donné (typiquement la mission qu'on est en train d'archiver).
function findNextFocusable(manifest, excludeId) {
  var missions = manifest.missions || []
  // Priorité 1 : active
  var next = missions.find(function(m) {
    return m.id !== excludeId && m.statut === 'active'
  })
  if (next) return next.id
  // Priorité 2 : preparee
  next = missions.find(function(m) {
    return m.id !== excludeId && m.statut === 'preparee'
  })
  if (next) return next.id
  return null
}

// GET /api/manifest — lecture pratique pour le client (et debug).
// L'aventures.html actuelle lit /data/missions_manifest.json directement
// via Nginx, donc cette route est facultative. Mais pratique pour curl.
app.get('/api/manifest', function(req, res) {
  const m = loadManifest()
  if (!m) return res.status(500).json({ ok:false, error:'manifeste introuvable ou corrompu' })
  res.json({ ok:true, manifest: m })
})

// POST /api/manifest/focus
// Body: { id: "echo_sister" }
// Bascule le focus sur la mission demandée. La mission doit exister et
// avoir un statut focusable (active ou preparee).
app.post('/api/manifest/focus', function(req, res) {
  const id = (req.body && req.body.id) || ''
  if (!id) return res.status(400).json({ ok:false, error:'id manquant' })

  enqueueManifestSave(function(manifest) {
    var mission = (manifest.missions || []).find(function(m){ return m.id === id })
    if (!mission) return { _error: 'mission introuvable: ' + id, _code: 404 }
    if (STATUTS_FOCUSABLES.indexOf(mission.statut) === -1) {
      return {
        _error: 'mission non-focusable (statut=' + mission.statut + ', requis: active ou preparee)',
        _code: 409
      }
    }
    var ancien = manifest.focus
    manifest.focus = id
    return { focus_avant: ancien, focus_apres: id, mission_titre: mission.titre }
  }).then(function(r) {
    if (r.ok) {
      console.log('[manifest] focus:', r.payload.focus_avant, '→', r.payload.focus_apres,
                  '(' + r.payload.mission_titre + ')', 'backup:', r.backup)
      try {
        antinetHelpers.appendLogByTag('mission-' + r.payload.focus_apres,
          'Mise en FOCUS (bascule depuis ' + (r.payload.focus_avant || '—') + ').',
          { titreSiCreation: r.payload.mission_titre })
      } catch(e) { console.error('[antinet] hook focus:', e.message) }
      res.json({ ok:true, focus: r.payload.focus_apres, manifest: r.manifest })
    } else {
      res.status(r.code || 500).json({ ok:false, error: r.error })
    }
  })
})

// POST /api/manifest/archive
// Body: { id: "..." }
// Marque la mission comme "archivee". Si c'était la mission en focus,
// auto-bascule le focus sur la prochaine mission focusable
// (active prioritaire, puis preparee).
// Si aucune autre mission n'est focusable → refus 409.
app.post('/api/manifest/archive', function(req, res) {
  const id = (req.body && req.body.id) || ''
  if (!id) return res.status(400).json({ ok:false, error:'id manquant' })

  enqueueManifestSave(function(manifest) {
    var mission = (manifest.missions || []).find(function(m){ return m.id === id })
    if (!mission) return { _error: 'mission introuvable: ' + id, _code: 404 }
    if (mission.statut === 'archivee') {
      return { _error: 'mission déjà archivée', _code: 409 }
    }

    var etaitFocus = (manifest.focus === id)
    var nouveauFocus = manifest.focus

    if (etaitFocus) {
      nouveauFocus = findNextFocusable(manifest, id)
      if (!nouveauFocus) {
        return {
          _error: 'aucune autre mission focusable (active ou preparee) — archivage refusé. Définis d\'abord une autre aventure comme focus, ou crée-en une nouvelle.',
          _code: 409
        }
      }
    }

    var statutAvant = mission.statut
    mission.statut = 'archivee'
    if (etaitFocus) manifest.focus = nouveauFocus

    return {
      id: id,
      statut_avant: statutAvant,
      etait_focus: etaitFocus,
      nouveau_focus: nouveauFocus,
      mission_titre: mission.titre
    }
  }).then(function(r) {
    if (r.ok) {
      var p = r.payload
      console.log('[manifest] archive:', p.id, '(' + p.mission_titre + ')',
                  p.etait_focus ? '— focus auto-basculé sur ' + p.nouveau_focus : '',
                  'backup:', r.backup)
      try {
        antinetHelpers.appendLogByTag('mission-' + p.id,
          'Mission ARCHIVÉE.' + (p.etait_focus ? ' Focus auto-basculé sur ' + p.nouveau_focus + '.' : ''),
          { titreSiCreation: p.mission_titre })
      } catch(e) { console.error('[antinet] hook archive:', e.message) }
      res.json({
        ok:true,
        id: p.id,
        etait_focus: p.etait_focus,
        nouveau_focus: p.nouveau_focus,
        manifest: r.manifest
      })
    } else {
      res.status(r.code || 500).json({ ok:false, error: r.error })
    }
  })
})


// POST /api/manifest/edit (Phase 5A)
// Body: { id: "...", patch: { titre, code, type, statut, icon, couleur_theme,
//                              synopsis_court, lieux_principaux, pnj_clefs,
//                              session_first, chapitres_total } }
//
// Met à jour les métadonnées d'une mission. Les champs `id` et `data_url`
// sont protégés (pas modifiables ici). Les statuts autorisés en édition sont
// active / preparee / terminee — pour archivee, passer par /archive.
//
// Si on change le statut d'une mission focus vers terminee :
//   - auto-bascule du focus sur la prochaine mission focusable (même règle qu'archive)
//   - si aucune autre n'est focusable → refus 409

const TYPES_VALIDES = ['campagne_principale', 'suite_directe', 'oneshot', 'side_quest', 'autre']
const STATUTS_EDITABLES = ['active', 'preparee', 'terminee']  // archivee passe par /archive

// Champs blacklistés : ne peuvent PAS être modifiés via /edit
const CHAMPS_PROTEGES = ['id', 'data_url']
// Champs autorisés : tout ce qui est métadonnée affichable
const CHAMPS_AUTORISES = [
  'code', 'titre', 'type', 'statut', 'icon', 'couleur_theme',
  'synopsis_court', 'lieux_principaux', 'pnj_clefs',
  'session_first', 'chapitres_total'
]

function validateEditPatch(patch) {
  if (!patch || typeof patch !== 'object') return 'patch manquant ou invalide'

  // Refuser tout champ protégé
  for (var i = 0; i < CHAMPS_PROTEGES.length; i++) {
    if (Object.prototype.hasOwnProperty.call(patch, CHAMPS_PROTEGES[i])) {
      return 'champ protégé non modifiable: ' + CHAMPS_PROTEGES[i]
    }
  }

  // Refuser tout champ inconnu (sécurité : on évite que le client glisse des trucs non prévus)
  var keys = Object.keys(patch)
  for (var j = 0; j < keys.length; j++) {
    if (CHAMPS_AUTORISES.indexOf(keys[j]) === -1) {
      return 'champ inconnu: ' + keys[j]
    }
  }

  // Validations de type/valeur
  if (patch.type !== undefined && TYPES_VALIDES.indexOf(patch.type) === -1) {
    return 'type invalide (attendus: ' + TYPES_VALIDES.join(', ') + ')'
  }
  if (patch.statut !== undefined && STATUTS_EDITABLES.indexOf(patch.statut) === -1) {
    return 'statut invalide en édition (attendus: ' + STATUTS_EDITABLES.join(', ') +
           '). Pour archivee, utiliser /api/manifest/archive'
  }
  if (patch.lieux_principaux !== undefined && !Array.isArray(patch.lieux_principaux)) {
    return 'lieux_principaux doit être un tableau'
  }
  if (patch.pnj_clefs !== undefined && !Array.isArray(patch.pnj_clefs)) {
    return 'pnj_clefs doit être un tableau'
  }
  if (patch.chapitres_total !== undefined &&
      (typeof patch.chapitres_total !== 'number' || patch.chapitres_total < 0)) {
    return 'chapitres_total doit être un nombre >= 0'
  }
  // Champs textes : on accepte string vide pour effacer un champ optionnel
  var champsTexte = ['code', 'titre', 'icon', 'couleur_theme', 'synopsis_court', 'session_first']
  for (var k = 0; k < champsTexte.length; k++) {
    var champ = champsTexte[k]
    if (patch[champ] !== undefined && typeof patch[champ] !== 'string') {
      return champ + ' doit être une chaîne'
    }
  }

  return null  // OK
}

app.post('/api/manifest/edit', function(req, res) {
  const id = (req.body && req.body.id) || ''
  const patch = req.body && req.body.patch
  if (!id) return res.status(400).json({ ok:false, error:'id manquant' })

  const validationError = validateEditPatch(patch)
  if (validationError) {
    return res.status(400).json({ ok:false, error: validationError })
  }

  enqueueManifestSave(function(manifest) {
    var mission = (manifest.missions || []).find(function(m){ return m.id === id })
    if (!mission) return { _error: 'mission introuvable: ' + id, _code: 404 }

    // Cas spécial : si on passe le focus en terminee, auto-bascule
    var etaitFocus = (manifest.focus === id)
    var nouveauFocus = manifest.focus
    var statutChange = (patch.statut !== undefined && patch.statut !== mission.statut)
    var passeEnTerminee = (statutChange && patch.statut === 'terminee')

    if (etaitFocus && passeEnTerminee) {
      nouveauFocus = findNextFocusable(manifest, id)
      if (!nouveauFocus) {
        return {
          _error: 'cette mission est en focus et passer son statut en "terminee" laisserait la campagne sans aucune mission focusable. Crée d\'abord une nouvelle aventure ou change le statut d\'une autre.',
          _code: 409
        }
      }
    }

    // Appliquer le patch (champs déjà validés)
    var anciensValeurs = {}
    var keys = Object.keys(patch)
    for (var i = 0; i < keys.length; i++) {
      anciensValeurs[keys[i]] = mission[keys[i]]
      mission[keys[i]] = patch[keys[i]]
    }

    if (etaitFocus && passeEnTerminee) {
      manifest.focus = nouveauFocus
    }

    return {
      id: id,
      mission_titre: mission.titre,
      champs_modifies: keys,
      anciens_valeurs: anciensValeurs,
      auto_bascule_focus: (etaitFocus && passeEnTerminee),
      nouveau_focus: nouveauFocus
    }
  }).then(function(r) {
    if (r.ok) {
      var p = r.payload
      console.log('[manifest] edit:', p.id, '(' + p.mission_titre + ')',
                  'champs:', p.champs_modifies.join(','),
                  p.auto_bascule_focus ? '— focus auto-basculé sur ' + p.nouveau_focus : '',
                  'backup:', r.backup)
      try {
        var logLine = 'Fiche éditée (' + p.champs_modifies.join(', ') + ').'
        if (p.champs_modifies.indexOf('statut') !== -1 && p.anciens_valeurs && p.anciens_valeurs.statut) {
          logLine = 'Statut changé : ' + p.anciens_valeurs.statut + ' → nouveau statut.' +
            (p.auto_bascule_focus ? ' Focus auto-basculé sur ' + p.nouveau_focus + '.' : '')
        }
        antinetHelpers.appendLogByTag('mission-' + p.id, logLine, { titreSiCreation: p.mission_titre })
      } catch(e) { console.error('[antinet] hook edit:', e.message) }
      res.json({
        ok: true,
        id: p.id,
        champs_modifies: p.champs_modifies,
        auto_bascule_focus: p.auto_bascule_focus,
        nouveau_focus: p.nouveau_focus,
        manifest: r.manifest
      })
    } else {
      res.status(r.code || 500).json({ ok:false, error: r.error })
    }
  })
})


// ════════════════════════════════════════════════

// GET /health
app.get('/health', function(req, res) {
  res.json({ ok:true, uptime: process.uptime(), ts: Date.now() })
})

// GET /states
app.get('/states', function(req, res) {
  const all = loadState()
  const keys = Object.keys(all).filter(k => !k.endsWith('_ts'))
  res.json({ ok:true, keys })
})

// ════════════════════════════════════════════════
// AUTO-LOGIN PAR TOKEN + PRÉSENCE (v2.1 avril 2026)
// ════════════════════════════════════════════════

const crypto = require('crypto')

function generateToken() {
  return crypto.randomBytes(6).toString('hex')  // 12 chars hex
}

function getOrInitTokens() {
  const state = loadState()
  const pjIds = CAMPAIGN_NARRATIVE.pjIds
  if (!state.__tokens || typeof state.__tokens !== 'object') {
    state.__tokens = {}
    pjIds.forEach(function(id) { state.__tokens[id] = generateToken() })
    saveState(state)
    console.log('Tokens PJ initialisés:', state.__tokens)
  } else {
    // Migration : ajouter les PJ manquants sans régénérer les autres
    let changed = false
    pjIds.forEach(function(id) {
      if (!state.__tokens[id]) {
        state.__tokens[id] = generateToken()
        changed = true
        console.log('Token ' + id + ' ajouté:', state.__tokens[id])
      }
    })
    if (changed) saveState(state)
  }
  return state.__tokens
}

// Présence en mémoire (pas de persistance)
const presence = {}  // { pjId: { page, ts, lastSeen } }

// Surveillance timeout : tous les 30s, log déco pour les PJ inactifs >45s
// (ping normal = 15s, donc 45s = 3 pings ratés = vraiment parti)
setInterval(function() {
  const now = Date.now()
  Object.keys(presence).forEach(function(pjId) {
    const p = presence[pjId]
    if (now - p.ts > 45000) {
      // Vérifier qu'on n'a pas déjà loggué le timeout (flag idempotent)
      if (!p.timeoutLogged) {
        try {
          addLog({ type:'disconnect', pjId, msg:'Timeout (>45s sans ping)', meta:'last:' + p.page })
        } catch(e) {}
        p.timeoutLogged = true
      }
      // Après 5min sans ping, on supprime carrément l'entrée
      if (now - p.ts > 300000) delete presence[pjId]
    }
  })
}, 30000)

// GET /tokens  → liste tous les tokens (pour MJ / page admin)
app.get('/tokens', function(req, res) {
  const tokens = getOrInitTokens()
  res.json({ ok:true, tokens })
})

// POST /tokens/regenerate  → régénère TOUS les tokens (invalide les URLs précédentes)
app.post('/tokens/regenerate', function(req, res) {
  const state = loadState()
  state.__tokens = {}
  CAMPAIGN_NARRATIVE.pjIds.forEach(function(id) { state.__tokens[id] = generateToken() })
  saveState(state)
  console.log('Tokens régénérés')
  res.json({ ok:true, tokens: state.__tokens })
})

// POST /tokens/regenerate/:pjId  → régénère UN SEUL token
app.post('/tokens/regenerate/:pjId', function(req, res) {
  const pjId = req.params.pjId
  const validPjs = CAMPAIGN_NARRATIVE.pjIds
  if (!validPjs.includes(pjId)) {
    return res.status(400).json({ ok:false, err:'invalid pjId' })
  }
  const state = loadState()
  if (!state.__tokens) state.__tokens = {}
  state.__tokens[pjId] = generateToken()
  saveState(state)
  console.log('Token régénéré pour ' + pjId)
  res.json({ ok:true, pjId, token: state.__tokens[pjId] })
})

// POST /auth/token  { token } → { ok, pjId } si valide
app.post('/auth/token', function(req, res) {
  const token = (req.body && req.body.token) || ''
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim()
  const ua = (req.headers['user-agent'] || '').slice(0, 60)
  if (!token) {
    addLog({ type:'error', pjId:'-', msg:'Auth sans token', meta:ip })
    return res.json({ ok:false, err:'no token' })
  }
  const tokens = getOrInitTokens()
  const pjId = Object.keys(tokens).find(k => tokens[k] === token)
  if (pjId) {
    addLog({ type:'connect', pjId, msg:'Auth token OK', meta:ip + ' · ' + ua })
    res.json({ ok:true, pjId })
  } else {
    addLog({ type:'error', pjId:'-', msg:'Token invalide: ' + token.slice(0,8) + '...', meta:ip })
    res.json({ ok:false, err:'invalid token' })
  }
})

// POST /presence  { pjId, page }
app.post('/presence', function(req, res) {
  const { pjId, page } = req.body || {}
  if (!pjId) return res.json({ ok:false })
  const now = Date.now()
  const prev = presence[pjId]
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim()

  // Détection nouvelle connexion : jamais vu OU timeout (>45s sans ping = considéré déco)
  if (!prev || (now - prev.ts) > 45000) {
    addLog({ type:'connect', pjId, msg:'Présence active sur ' + (page || 'unknown'), meta:ip })
  }
  // Détection changement de page (utile pour suivre la nav PJ)
  else if (prev.page && page && prev.page !== page) {
    addLog({ type:'action', pjId, msg:'Navigation: ' + prev.page + ' → ' + page })
  }

  presence[pjId] = {
    page: page || 'unknown',
    ts: now,
    lastSeen: new Date().toISOString()
  }
  res.json({ ok:true })
})

// GET /presence  → snapshot de toutes les présences
app.get('/presence', function(req, res) {
  const now = Date.now()
  const snapshot = {}
  Object.keys(presence).forEach(function(pjId) {
    const p = presence[pjId]
    const age = now - p.ts
    let status = 'offline'
    if (age < 30000) status = 'online'         // < 30s : actif
    else if (age < 120000) status = 'idle'     // < 2min : idle
    snapshot[pjId] = {
      page: p.page,
      ts: p.ts,
      ageMs: age,
      status
    }
  })
  // Inclure aussi les PJ absents (offline)
  ;CAMPAIGN_NARRATIVE.pjIds.concat(['mj']).forEach(function(id) {
    if (!snapshot[id]) snapshot[id] = { page:null, ts:0, ageMs:Infinity, status:'offline' }
  })
  res.json({ ok:true, presence: snapshot, now })
})

// DELETE /presence/:pjId  → PJ se déconnecte proprement
app.delete('/presence/:pjId', function(req, res) {
  const pjId = req.params.pjId
  if (presence[pjId]) {
    addLog({ type:'disconnect', pjId, msg:'Déconnexion volontaire' })
    delete presence[pjId]
  }
  res.json({ ok:true })
})

// POST /presence/:pjId  → utilisé par navigator.sendBeacon (qui ne supporte pas DELETE)
// Côté sync.js, on appelle cette URL au beforeunload
app.post('/presence/:pjId', function(req, res) {
  const pjId = req.params.pjId
  if (presence[pjId]) {
    addLog({ type:'disconnect', pjId, msg:'Fermeture onglet (beacon)' })
    delete presence[pjId]
  }
  res.json({ ok:true })
})

// ════════════════════════════════════════════════
// LOT 4 — Monitoring, backup, logs
// ════════════════════════════════════════════════

const LOGS_FILE = '/data/logs.json'       // Historique connexions/events (≤500 entrées)
const ACTIONS_FILE = '/data/actions.json' // Dernières actions PJ (≤50 entrées live)
const STATS_FILE = '/data/stats.json'     // Compteurs jets par PJ par session
const SNAPSHOTS_FILE = '/data/snapshots.json' // Snapshots combat
const BACKUPS_DIR = '/data/backups'

// ---- LOGS CONNEXIONS ----
function loadLogs() {
  try { if (fs.existsSync(LOGS_FILE)) return JSON.parse(fs.readFileSync(LOGS_FILE,'utf8')) } catch(e){}
  return { entries: [] }
}
function saveLogs(data) {
  try { fs.writeFileSync(LOGS_FILE, JSON.stringify(data), 'utf8'); return true } catch(e){ return false }
}
function addLog(entry) {
  const data = loadLogs()
  data.entries = data.entries || []
  entry.ts = Date.now()
  data.entries.unshift(entry)
  if (data.entries.length > 500) data.entries = data.entries.slice(0, 500)
  saveLogs(data)
}

app.get('/logs', function(req, res) {
  res.json({ ok:true, ...loadLogs() })
})
app.post('/logs', function(req, res) {
  addLog(req.body || {})
  res.json({ ok:true })
})
app.post('/logs/clear', function(req, res) {
  saveLogs({ entries: [] })
  res.json({ ok:true })
})

// ---- BANKING : endpoint MJ pour forcer un auto-tick maintenant ----
// Permet au MJ de tester le mecanisme ou de rattraper un tick manque.
// Replique applyAutoTickServer() en mode synchrone-like.
app.post('/banking/auto-tick-now', function(req, res) {
  applyAutoTickServer()
  res.json({ ok:true, message:'auto-tick-now declenche (verifier console)' })
})

// ---- ACTIONS PJ (log live) ----
function loadActions() {
  try { if (fs.existsSync(ACTIONS_FILE)) return JSON.parse(fs.readFileSync(ACTIONS_FILE,'utf8')) } catch(e){}
  return { entries: [] }
}
function saveActions(data) {
  try { fs.writeFileSync(ACTIONS_FILE, JSON.stringify(data), 'utf8'); return true } catch(e){ return false }
}

app.get('/actions', function(req, res) {
  res.json({ ok:true, ...loadActions() })
})
app.post('/actions', function(req, res) {
  const data = loadActions()
  data.entries = data.entries || []
  const entry = req.body || {}
  entry.ts = Date.now()
  data.entries.unshift(entry)
  if (data.entries.length > 50) data.entries = data.entries.slice(0, 50)
  saveActions(data)
  res.json({ ok:true })
})
app.post('/actions/clear', function(req, res) {
  saveActions({ entries: [] })
  res.json({ ok:true })
})

// ---- STATS DE SESSION (jets, etc.) ----
function loadStats() {
  try { if (fs.existsSync(STATS_FILE)) return JSON.parse(fs.readFileSync(STATS_FILE,'utf8')) } catch(e){}
  return { sessionStart: Date.now(), counters: {} }
}
function saveStats(data) {
  try { fs.writeFileSync(STATS_FILE, JSON.stringify(data), 'utf8'); return true } catch(e){ return false }
}

app.get('/stats', function(req, res) {
  res.json({ ok:true, ...loadStats() })
})
app.post('/stats/incr', function(req, res) {
  const data = loadStats()
  const pjId = (req.body && req.body.pjId) || 'unknown'
  const counter = (req.body && req.body.counter) || 'jets'
  data.counters = data.counters || {}
  data.counters[pjId] = data.counters[pjId] || {}
  data.counters[pjId][counter] = (data.counters[pjId][counter] || 0) + 1
  saveStats(data)
  res.json({ ok:true, counters: data.counters })
})
app.post('/stats/reset', function(req, res) {
  saveStats({ sessionStart: Date.now(), counters: {} })
  saveMoral({ snapshots: [], sessionStart: Date.now() })
  res.json({ ok:true })
})

// ════════════════════════════════════════════════
// LOT 5C — MORAL AUTO-CALCULÉ (basé sur les jets)
// ════════════════════════════════════════════════
//
// Formule : moral = 50 + (successes×2) - (fumbles×8) + (exceptional×5) - (fails×1)
// Borné 0-100. 50 = neutre. 0 = désespoir. 100 = euphorie.
//
// Historique : snapshot des 6 PJ toutes les 60 secondes (stocké dans moral.json)
// Graph : côté client (Chart.js) qui lit /moral/history

const MORAL_FILE = '/data/moral.json'

function loadMoral() {
  try { if (fs.existsSync(MORAL_FILE)) return JSON.parse(fs.readFileSync(MORAL_FILE,'utf8')) } catch(e){}
  return { snapshots: [], sessionStart: Date.now() }
}
function saveMoral(data) {
  try { fs.writeFileSync(MORAL_FILE, JSON.stringify(data), 'utf8'); return true } catch(e){ return false }
}

// Calcule le moral instantané d'un PJ à partir de ses compteurs
function computePjMoral(counters) {
  const success = counters.success || 0
  const fumbles = counters.fumbles || 0
  const exceptional = counters.exceptional || 0
  const jets = counters.jets || 0
  const fails = Math.max(0, jets - success - fumbles)  // échecs non-fumble
  const score = 50 + (success * 2) - (fumbles * 8) + (exceptional * 5) - (fails * 1)
  return Math.max(0, Math.min(100, score))
}

// GET /moral/current  → moral actuel de tous les PJ + moyenne groupe
app.get('/moral/current', function(req, res) {
  const stats = loadStats()
  const counters = stats.counters || {}
  const PJ_IDS_MORAL = CAMPAIGN_NARRATIVE.pjIds
  const moral = {}
  let sumActive = 0
  let nbActive = 0
  PJ_IDS_MORAL.forEach(function(pjId) {
    const pjCounters = counters[pjId] || {}
    const score = computePjMoral(pjCounters)
    moral[pjId] = {
      score: score,
      jets: pjCounters.jets || 0,
      success: pjCounters.success || 0,
      fumbles: pjCounters.fumbles || 0,
      exceptional: pjCounters.exceptional || 0,
      fails: Math.max(0, (pjCounters.jets || 0) - (pjCounters.success || 0) - (pjCounters.fumbles || 0))
    }
    // Compter dans la moyenne groupe seulement les PJ qui ont tiré au moins 1 fois
    if ((pjCounters.jets || 0) > 0) {
      sumActive += score
      nbActive++
    }
  })
  const groupMoral = nbActive > 0 ? Math.round(sumActive / nbActive) : 50
  res.json({
    ok: true,
    ts: Date.now(),
    moral: moral,
    group: {
      score: groupMoral,
      activePjCount: nbActive
    }
  })
})

// GET /moral/history  → série temporelle pour le graph
app.get('/moral/history', function(req, res) {
  const data = loadMoral()
  res.json({
    ok: true,
    sessionStart: data.sessionStart || null,
    snapshots: data.snapshots || []
  })
})

// POST /moral/reset  → réinitialiser l'historique
app.post('/moral/reset', function(req, res) {
  saveMoral({ snapshots: [], sessionStart: Date.now() })
  res.json({ ok: true })
})

// Capture automatique : toutes les 60s, on ajoute un point à l'historique
function captureMoralSnapshot() {
  try {
    const stats = loadStats()
    const counters = stats.counters || {}
    const PJ_IDS_MORAL = CAMPAIGN_NARRATIVE.pjIds
    const snapshot = { ts: Date.now(), moral: {}, groupScore: 50 }
    let sumActive = 0
    let nbActive = 0
    PJ_IDS_MORAL.forEach(function(pjId) {
      const pjCounters = counters[pjId] || {}
      const score = computePjMoral(pjCounters)
      snapshot.moral[pjId] = score
      if ((pjCounters.jets || 0) > 0) { sumActive += score; nbActive++ }
    })
    snapshot.groupScore = nbActive > 0 ? Math.round(sumActive / nbActive) : 50
    snapshot.activePjCount = nbActive

    const moralData = loadMoral()
    moralData.snapshots = moralData.snapshots || []
    if (!moralData.sessionStart) moralData.sessionStart = Date.now()

    // Éviter les doublons inutiles : ne sauvegarder que si changement ou si > 60s depuis dernier
    const last = moralData.snapshots[moralData.snapshots.length - 1]
    const changed = !last || JSON.stringify(last.moral) !== JSON.stringify(snapshot.moral)
    const timeSinceLast = last ? (Date.now() - last.ts) : Infinity
    if (changed || timeSinceLast > 300000) {  // force un point toutes les 5 min même sans changement
      moralData.snapshots.push(snapshot)
      // Garder 300 snapshots max (5 h à 1/min)
      if (moralData.snapshots.length > 300) moralData.snapshots = moralData.snapshots.slice(-300)
      saveMoral(moralData)
    }
  } catch(e) {
    console.error('captureMoralSnapshot:', e.message)
  }
}

// Capture toutes les 60 secondes
setInterval(captureMoralSnapshot, 60 * 1000)
// Capture initiale après 5s (sert aussi de sanity check au démarrage)
setTimeout(captureMoralSnapshot, 5000)

// ---- SNAPSHOTS COMBAT (save/restore état state.json) ----
function loadSnapshots() {
  try { if (fs.existsSync(SNAPSHOTS_FILE)) return JSON.parse(fs.readFileSync(SNAPSHOTS_FILE,'utf8')) } catch(e){}
  return { list: [] }
}
function saveSnapshots(data) {
  try { fs.writeFileSync(SNAPSHOTS_FILE, JSON.stringify(data), 'utf8'); return true } catch(e){ return false }
}

app.get('/snapshots', function(req, res) {
  const data = loadSnapshots()
  // Renvoyer sans les données lourdes (juste métadonnées)
  const meta = (data.list || []).map(function(s){
    return { id: s.id, label: s.label, ts: s.ts, bytes: JSON.stringify(s.state).length }
  })
  res.json({ ok:true, list: meta })
})

app.post('/snapshots/create', function(req, res) {
  const data = loadSnapshots()
  const currentState = loadState()
  const snapshot = {
    id: 'snap_' + Date.now(),
    label: (req.body && req.body.label) || 'Snapshot ' + new Date().toLocaleTimeString(),
    ts: Date.now(),
    state: currentState
  }
  data.list = data.list || []
  data.list.unshift(snapshot)
  if (data.list.length > 10) data.list = data.list.slice(0, 10)  // Max 10 snapshots
  saveSnapshots(data)
  console.log('Snapshot créé:', snapshot.id, '-', snapshot.label)
  res.json({ ok:true, id: snapshot.id })
})

// Fix #35 - Cles "persistantes" qui survivent a un snapshot/restore
// (modules economiques + tokens auth — pas de raison de les revenir en arriere)
const PERSISTENT_KEYS_ON_RESTORE = [
  'campagne_group_funds_v1',
  'campagne_loans_v1',
  'campagne_expenses_config_v1',
  'campagne_expenses_history_v1',
  'campagne_rewards_distributed_v2',
  'campagne_rewards_history_v1',
  'campagne_pending_sales_v1',
  'campagne_pj_notifs_v1',
  '__tokens'
]

app.post('/snapshots/restore/:id', function(req, res) {
  const data = loadSnapshots()
  const snap = (data.list || []).find(function(s){ return s.id === req.params.id })
  if (!snap) return res.status(404).json({ ok:false, err:'Snapshot introuvable' })
  // Sauvegarder l'état actuel avant restore (safety)
  const currentState = loadState()
  const safetySnap = {
    id: 'auto_pre_restore_' + Date.now(),
    label: 'AUTO pre-restore ' + new Date().toLocaleTimeString(),
    ts: Date.now(),
    state: currentState
  }
  data.list.unshift(safetySnap)
  if (data.list.length > 10) data.list = data.list.slice(0, 10)
  saveSnapshots(data)
  // Restaurer en preservant les cles persistantes (Fix #35)
  const restoredState = Object.assign({}, snap.state)
  PERSISTENT_KEYS_ON_RESTORE.forEach(function(key) {
    if (currentState[key] !== undefined) {
      restoredState[key] = currentState[key]
    }
  })
  saveState(restoredState)
  console.log('Snapshot restauré:', snap.id, '- cles persistantes preservees:', PERSISTENT_KEYS_ON_RESTORE.filter(k => currentState[k] !== undefined).length)
  res.json({ ok:true })
})

app.delete('/snapshots/:id', function(req, res) {
  const data = loadSnapshots()
  data.list = (data.list || []).filter(function(s){ return s.id !== req.params.id })
  saveSnapshots(data)
  res.json({ ok:true })
})

// ---- BACKUP AUTO DU STATE ----
function doBackup() {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) fs.mkdirSync(BACKUPS_DIR, { recursive: true })
    const state = loadState()
    const date = new Date().toISOString().slice(0, 10)  // YYYY-MM-DD
    const backupFile = path.join(BACKUPS_DIR, 'state_' + date + '.json')
    fs.writeFileSync(backupFile, JSON.stringify(state, null, 2), 'utf8')
    // Nettoyer : garder 7 derniers jours
    const files = fs.readdirSync(BACKUPS_DIR).filter(function(f){ return f.startsWith('state_') && f.endsWith('.json') })
    files.sort().reverse()
    files.slice(7).forEach(function(oldFile){
      try { fs.unlinkSync(path.join(BACKUPS_DIR, oldFile)) } catch(e){}
    })
    console.log('Backup créé:', backupFile)
    return true
  } catch(e) {
    console.error('doBackup:', e.message)
    return false
  }
}

app.post('/backup/now', function(req, res) {
  const ok = doBackup()
  res.json({ ok: ok })
})

app.get('/backup/list', function(req, res) {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) return res.json({ ok:true, list: [] })
    const files = fs.readdirSync(BACKUPS_DIR)
      .filter(function(f){ return f.startsWith('state_') && f.endsWith('.json') })
      .map(function(f){
        const full = path.join(BACKUPS_DIR, f)
        const stat = fs.statSync(full)
        return { name: f, size: stat.size, ts: stat.mtimeMs }
      })
      .sort(function(a,b){ return b.ts - a.ts })
    res.json({ ok:true, list: files })
  } catch(e) {
    res.status(500).json({ ok:false, err: e.message })
  }
})

// Auto-backup chaque 24h (et une fois au démarrage après 30s)
setTimeout(doBackup, 30000)
setInterval(doBackup, 24 * 60 * 60 * 1000)

// ════════════════════════════════════════════════
// LOT 5A — CHAT ÉQUIPAGE + WHISPERS MJ
// ════════════════════════════════════════════════
//
// Structure : /data/chat.json
//   {
//     crew: [ {id, ts, from, fromName, text}, ... ],       // canal équipage (tous)
//     whispers: {
//       alice: [ {id, ts, from, fromName, text}, ... ],    // PJ ↔ MJ (privé)
//       bob: [...],
//       ...
//     }
//   }

const CHAT_FILE = '/data/chat.json'

function loadChat() {
  try { if (fs.existsSync(CHAT_FILE)) return JSON.parse(fs.readFileSync(CHAT_FILE,'utf8')) } catch(e){}
  return { crew: [], whispers: {} }
}
function saveChat(data) {
  try { fs.writeFileSync(CHAT_FILE, JSON.stringify(data), 'utf8'); return true } catch(e){ return false }
}

// GET /chat/crew?since=<ts>
//   Renvoie les messages crew après <since> (ou tous si absent)
app.get('/chat/crew', function(req, res) {
  const data = loadChat()
  const since = parseInt(req.query.since) || 0
  const msgs = (data.crew || []).filter(function(m){ return m.ts > since })
  res.json({ ok:true, messages: msgs, serverTs: Date.now() })
})

// POST /chat/crew  { from, fromName, text }
app.post('/chat/crew', function(req, res) {
  const data = loadChat()
  data.crew = data.crew || []
  const body = req.body || {}
  if (!body.text || !body.from) return res.status(400).json({ ok:false, err:'from+text requis' })
  const msg = {
    id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2,7),
    ts: Date.now(),
    from: body.from,
    fromName: body.fromName || body.from,
    text: String(body.text).slice(0, 800)  // Max 800 chars par message
  }
  data.crew.push(msg)
  // Garder 200 derniers messages max
  if (data.crew.length > 200) data.crew = data.crew.slice(-200)
  saveChat(data)
  res.json({ ok:true, message: msg })
})

// GET /chat/whisper/:pjId?since=<ts>
//   Renvoie les whispers PJ<->MJ après <since>
app.get('/chat/whisper/:pjId', function(req, res) {
  const data = loadChat()
  const since = parseInt(req.query.since) || 0
  const pjId = req.params.pjId
  data.whispers = data.whispers || {}
  const msgs = (data.whispers[pjId] || []).filter(function(m){ return m.ts > since })
  res.json({ ok:true, messages: msgs, serverTs: Date.now() })
})

// POST /chat/whisper/:pjId  { from, fromName, text }
//   Note : from peut être le pjId OU "mj" — les 2 participants partagent le même fil
app.post('/chat/whisper/:pjId', function(req, res) {
  const data = loadChat()
  data.whispers = data.whispers || {}
  const pjId = req.params.pjId
  data.whispers[pjId] = data.whispers[pjId] || []
  const body = req.body || {}
  if (!body.text || !body.from) return res.status(400).json({ ok:false, err:'from+text requis' })
  const msg = {
    id: 'w_' + Date.now() + '_' + Math.random().toString(36).slice(2,7),
    ts: Date.now(),
    from: body.from,       // "alice", "mj", etc.
    fromName: body.fromName || body.from,
    text: String(body.text).slice(0, 800)
  }
  data.whispers[pjId].push(msg)
  if (data.whispers[pjId].length > 100) data.whispers[pjId] = data.whispers[pjId].slice(-100)
  saveChat(data)
  res.json({ ok:true, message: msg })
})

// GET /chat/whispers  (MJ only — liste de tous les fils whisper)
app.get('/chat/whispers', function(req, res) {
  const data = loadChat()
  data.whispers = data.whispers || {}
  const summary = {}
  Object.keys(data.whispers).forEach(function(pjId){
    const msgs = data.whispers[pjId] || []
    const last = msgs.length ? msgs[msgs.length-1] : null
    summary[pjId] = {
      count: msgs.length,
      lastTs: last ? last.ts : 0,
      lastFrom: last ? last.from : null,
      lastText: last ? last.text.slice(0, 60) : ''
    }
  })
  res.json({ ok:true, summary: summary, serverTs: Date.now() })
})

// POST /chat/clear  (MJ only — vide le canal équipage OU un whisper)
//   body: { channel: "crew" } OU { channel: "whisper", pjId: "alice" }
app.post('/chat/clear', function(req, res) {
  const data = loadChat()
  const body = req.body || {}
  if (body.channel === 'crew') {
    data.crew = []
  } else if (body.channel === 'whisper' && body.pjId) {
    data.whispers = data.whispers || {}
    data.whispers[body.pjId] = []
  } else {
    return res.status(400).json({ ok:false, err:'channel manquant' })
  }
  saveChat(data)
  res.json({ ok:true })
})

// ════════════════════════════════════════════════
// LOT 5B — EXPORT SESSION JSON
// ════════════════════════════════════════════════
//
// Archive complète téléchargeable : état PJ, chat, logs, stats, snapshots, etc.
// Utile pour :
// - Archiver une session une fois finie
// - Backup manuel externe
// - Debug / analyse après coup
// - Transfert vers un autre serveur

// GET /export/session
//   Renvoie un gros JSON avec tout l'état actuel
app.get('/export/session', function(req, res) {
  try {
    const state = loadState()
    const logs = loadLogs()
    const actions = loadActions()
    const stats = loadStats()
    const chat = loadChat()
    const snapshots = loadSnapshots()

    // Extraire les états PJ depuis state
    // Les clés des PJ dans state ressemblent à "campagne_pj_kael_v1", etc.
    const pjStates = {}
    const PJ_IDS_EXPORT = CAMPAIGN_NARRATIVE.pjIds
    PJ_IDS_EXPORT.forEach(function(pjId) {
      const key = 'campagne_pj_' + pjId + '_v1'
      if (state[key]) pjStates[pjId] = state[key]
    })

    // Autres clés intéressantes de l'état
    const sessionKeys = {}
    const interestingKeys = [
      'm_campaign_special_tier_v1',
      'm_campaign_handout_v1',
      'campagne_traveller_clock_v1',
      'campagne_timer_v1',
      'campagne_session_active_v1',
      'campagne_ready_v1',
      'campagne_current_scene',
      'campagne_current_pnj',
      'campagne_encounter_state',
      'campagne_combat_state',
      // Modules economiques (etapes 1-4 avril 2026)
      'campagne_group_funds_v1',
      'campagne_loans_v1',
      'campagne_expenses_config_v1',
      'campagne_expenses_history_v1',
      'campagne_rewards_distributed_v2',
      'campagne_rewards_history_v1',
      'campagne_shop_v1',
      'campagne_pj_notifs_v1'
    ]
    interestingKeys.forEach(function(k) {
      if (state[k] !== undefined) sessionKeys[k] = state[k]
    })

    // Récupérer aussi tokens + presence pour debug
    const tokensInfo = getOrInitTokens()
    const tokensMeta = { pj_ids: Object.keys(tokensInfo), count: Object.keys(tokensInfo).length }

    const exportData = {
      _meta: {
        exportedAt: new Date().toISOString(),
        exportTs: Date.now(),
        exportVersion: 'FarholdOS-export-v1',
        campaign: process.env.CAMPAIGN_NAME || 'Untitled Campaign',
        format: 'Mongoose Traveller 2nd Edition',
        system: process.env.CAMPAIGN_SETTING || 'Custom setting'
      },
      _stats: {
        pjCount: Object.keys(pjStates).length,
        chatCrewMessages: (chat.crew || []).length,
        chatWhisperThreads: Object.keys(chat.whispers || {}).length,
        chatWhisperMessages: Object.values(chat.whispers || {}).reduce(function(s, arr) { return s + (arr || []).length }, 0),
        connectionLogs: (logs.entries || []).length,
        recentActions: (actions.entries || []).length,
        snapshotsCount: (snapshots.list || []).length,
        sessionStart: stats.sessionStart || null,
        sessionDurationMin: stats.sessionStart ? Math.floor((Date.now() - stats.sessionStart) / 60000) : null
      },
      pjStates: pjStates,
      session: sessionKeys,
      chat: chat,
      logs: logs,
      actions: actions,
      stats: stats,
      snapshots: (snapshots.list || []).map(function(s) {
        // Ne pas inclure le contenu complet des snapshots (gros)
        return { id: s.id, label: s.label, ts: s.ts, bytes: JSON.stringify(s.state).length }
      }),
      tokens: tokensMeta,
      // On inclut aussi l'état brut complet (pour restore 100% fidèle plus tard)
      fullState: state
    }

    // Headers : force download en tant que fichier JSON
    const date = new Date().toISOString().slice(0, 19).replace(/:/g, '-')
    const filename = 'session_export_' + date + '.json'

    const asDownload = req.query.download === '1'
    if (asDownload) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"')
      res.send(JSON.stringify(exportData, null, 2))
    } else {
      // Mode preview : retour JSON normal
      res.json(exportData)
    }
    console.log('Export session : ' + filename + ' (' + exportData._stats.pjCount + ' PJ, ' + exportData._stats.chatCrewMessages + ' msgs crew)')
  } catch(e) {
    console.error('export/session:', e.message)
    res.status(500).json({ ok: false, err: e.message })
  }
})

// GET /export/preview
//   Version légère, sans fullState, pour aperçu rapide
app.get('/export/preview', function(req, res) {
  try {
    const logs = loadLogs()
    const actions = loadActions()
    const stats = loadStats()
    const chat = loadChat()
    const snapshots = loadSnapshots()
    const state = loadState()

    const PJ_IDS_EXPORT = CAMPAIGN_NARRATIVE.pjIds
    const pjSummary = {}
    PJ_IDS_EXPORT.forEach(function(pjId) {
      const key = 'campagne_pj_' + pjId + '_v1'
      if (state[key]) {
        pjSummary[pjId] = {
          credits: state[key].credits || 0,
          rads: state[key].rads || 0,
          uppHp: state[key].upp || null,
          rollLogSize: (state[key].rollLog || []).length,
          lastSave: state[key].lastSave || null
        }
      }
    })

    res.json({
      ok: true,
      preview: {
        exportedAt: new Date().toISOString(),
        pjCount: Object.keys(pjSummary).length,
        pjSummary: pjSummary,
        chatCrewMessages: (chat.crew || []).length,
        chatWhisperMessages: Object.values(chat.whispers || {}).reduce(function(s, arr) { return s + (arr || []).length }, 0),
        connectionLogs: (logs.entries || []).length,
        recentActions: (actions.entries || []).length,
        snapshotsCount: (snapshots.list || []).length,
        sessionDurationMin: stats.sessionStart ? Math.floor((Date.now() - stats.sessionStart) / 60000) : 0,
        specialTier: state.m_campaign_special_tier_v1 ? state.m_campaign_special_tier_v1.palier : 0,
        travellerClock: state.campagne_traveller_clock_v1 ? state.campagne_traveller_clock_v1.baseImperial : null,
        stateKeyCount: Object.keys(state).length
      }
    })
  } catch(e) {
    res.status(500).json({ ok: false, err: e.message })
  }
})

// ════════════════════════════════════════════════════════════════
// FEATURES 13-PACK — Nouveaux endpoints
// ════════════════════════════════════════════════════════════════

// ─── Files de stockage ───────────────────────────────────
const VOTES_FILE = '/data/votes.json'
const TIMER_NAR_FILE = '/data/timer_narratif.json'
const PAUSE_FILE = '/data/pause.json'
const CONFIDENCE_FILE = '/data/confidence.json'
const BANQUE_PNJ_FILE = '/data/banque_pnj.json'
const REPLAY_FILE = '/data/replay.json'
const WOUNDS_FILE = '/data/wounds.json'
const NOTEBOOK_FILE = '/data/notebook.json'
const PUBLIC_DICE_FILE = '/data/public_dice.json'
const SESSION_RECAP_FILE = '/data/session_recap.json'

function loadJsonFile(path, defaults) {
  try {
    if (fs.existsSync(path)) return JSON.parse(fs.readFileSync(path, 'utf8'))
  } catch(e) { console.error('loadJsonFile ' + path + ':', e.message) }
  return defaults || {}
}
function saveJsonFile(path, data) {
  try {
    fs.writeFileSync(path, JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch(e) { console.error('saveJsonFile ' + path + ':', e.message); return false }
}

// ════════════════════════════════════════════════
// FEATURE #4 — VOTES rapides
// ════════════════════════════════════════════════
// POST /vote/start { question, options:[], anonymous, durationSec? }
// POST /vote/cast  { pjId, optionIdx }
// POST /vote/end
// GET  /vote/current

app.post('/vote/start', function(req, res) {
  const { question, options, anonymous, durationSec } = req.body || {}
  if (!question || !options || !options.length) return res.status(400).json({ ok:false, err:'question + options requis' })
  const vote = {
    id: 'vote_' + Date.now(),
    question: String(question).slice(0, 300),
    options: options.slice(0, 6).map(o => String(o).slice(0, 100)),
    anonymous: !!anonymous,
    startedAt: Date.now(),
    endsAt: durationSec ? Date.now() + (durationSec * 1000) : null,
    active: true,
    casts: {}  // pjId -> optionIdx
  }
  saveJsonFile(VOTES_FILE, { current: vote, history: (loadJsonFile(VOTES_FILE).history || []) })
  console.log('Vote démarré:', vote.id, '-', vote.question)
  res.json({ ok:true, vote: vote })
})

app.post('/vote/cast', function(req, res) {
  const { pjId, optionIdx } = req.body || {}
  if (!pjId || optionIdx === undefined) return res.status(400).json({ ok:false, err:'pjId + optionIdx requis' })
  const data = loadJsonFile(VOTES_FILE, { current: null, history: [] })
  if (!data.current || !data.current.active) return res.status(400).json({ ok:false, err:'Pas de vote actif' })
  if (data.current.endsAt && Date.now() > data.current.endsAt) {
    data.current.active = false
    saveJsonFile(VOTES_FILE, data)
    return res.status(400).json({ ok:false, err:'Vote terminé' })
  }
  data.current.casts[pjId] = parseInt(optionIdx)
  saveJsonFile(VOTES_FILE, data)
  res.json({ ok:true })
})

app.post('/vote/end', function(req, res) {
  const data = loadJsonFile(VOTES_FILE, { current: null, history: [] })
  if (!data.current) return res.json({ ok:true, ended: false })
  data.current.active = false
  data.current.endedAt = Date.now()
  data.history = data.history || []
  data.history.unshift(data.current)
  if (data.history.length > 30) data.history = data.history.slice(0, 30)
  data.current = null
  saveJsonFile(VOTES_FILE, data)
  res.json({ ok:true, ended: true })
})

app.get('/vote/current', function(req, res) {
  const data = loadJsonFile(VOTES_FILE, { current: null, history: [] })
  res.json({ ok:true, vote: data.current })
})

app.get('/vote/history', function(req, res) {
  const data = loadJsonFile(VOTES_FILE, { current: null, history: [] })
  res.json({ ok:true, history: data.history || [] })
})

// ════════════════════════════════════════════════
// FEATURE #2 — TIMER NARRATIF
// ════════════════════════════════════════════════
// POST /timer-narratif { label, totalSec, color? }   — démarre
// POST /timer-narratif/stop                          — arrête
// GET  /timer-narratif

app.post('/timer-narratif', function(req, res) {
  const { label, totalSec, color, pulseAt } = req.body || {}
  if (!label || !totalSec) return res.status(400).json({ ok:false, err:'label + totalSec requis' })
  const timer = {
    id: 'tnar_' + Date.now(),
    label: String(label).slice(0, 100),
    totalSec: parseInt(totalSec),
    startTs: Date.now(),
    endTs: Date.now() + (parseInt(totalSec) * 1000),
    color: color || '#ff4040',
    pulseAt: pulseAt || [50, 25, 10],  // % restants où ça pulse
    active: true
  }
  saveJsonFile(TIMER_NAR_FILE, timer)
  console.log('Timer narratif démarré:', timer.label, '-', timer.totalSec + 's')
  res.json({ ok:true, timer: timer })
})

app.post('/timer-narratif/stop', function(req, res) {
  const timer = loadJsonFile(TIMER_NAR_FILE, null)
  if (timer) {
    timer.active = false
    timer.stoppedAt = Date.now()
    saveJsonFile(TIMER_NAR_FILE, timer)
  }
  res.json({ ok:true })
})

app.get('/timer-narratif', function(req, res) {
  const timer = loadJsonFile(TIMER_NAR_FILE, null)
  if (timer && timer.active && Date.now() > timer.endTs) {
    timer.active = false
    timer.expired = true
    saveJsonFile(TIMER_NAR_FILE, timer)
  }
  res.json({ ok:true, timer: timer })
})

// ════════════════════════════════════════════════
// FEATURE #5 — PAUSE NARRATIVE
// ════════════════════════════════════════════════
// POST /pause/start { message?, audioUrl? }
// POST /pause/stop
// GET  /pause

app.post('/pause/start', function(req, res) {
  const { message, audioUrl } = req.body || {}
  const pause = {
    active: true,
    message: (message && String(message).slice(0, 300)) || 'PAUSE — Le MJ pose le décor.',
    audioUrl: audioUrl || null,
    startedAt: Date.now()
  }
  saveJsonFile(PAUSE_FILE, pause)
  res.json({ ok:true, pause: pause })
})

app.post('/pause/stop', function(req, res) {
  saveJsonFile(PAUSE_FILE, { active: false, stoppedAt: Date.now() })
  res.json({ ok:true })
})

app.get('/pause', function(req, res) {
  res.json({ ok:true, pause: loadJsonFile(PAUSE_FILE, { active: false }) })
})

// ════════════════════════════════════════════════
// FEATURE #6 — DÉ PUBLIC PARTAGÉ
// ════════════════════════════════════════════════
// POST /public-dice { pjId, pjName, color, label, total, dice, target?, success?, fumble?, exceptional? }
// GET  /public-dice/recent?since=ts

app.post('/public-dice', function(req, res) {
  const body = req.body || {}
  const data = loadJsonFile(PUBLIC_DICE_FILE, { rolls: [] })
  const roll = {
    id: 'roll_' + Date.now() + '_' + Math.random().toString(36).slice(2,7),
    ts: Date.now(),
    pjId: body.pjId || '?',
    pjName: body.pjName || body.pjId || '?',
    color: body.color || '#a8b8c8',
    label: String(body.label || 'Jet').slice(0, 80),
    total: body.total,
    dice: body.dice || [],
    target: body.target,
    success: body.success,
    fumble: body.fumble,
    exceptional: body.exceptional
  }
  data.rolls = data.rolls || []
  data.rolls.unshift(roll)
  if (data.rolls.length > 100) data.rolls = data.rolls.slice(0, 100)
  saveJsonFile(PUBLIC_DICE_FILE, data)
  res.json({ ok:true, roll: roll })
})

app.get('/public-dice/recent', function(req, res) {
  const data = loadJsonFile(PUBLIC_DICE_FILE, { rolls: [] })
  const since = parseInt(req.query.since) || 0
  const rolls = (data.rolls || []).filter(r => r.ts > since)
  res.json({ ok:true, rolls: rolls, serverTs: Date.now() })
})

// ════════════════════════════════════════════════
// FEATURE #8 — CONFIDENCE (whisper IA-générée d'un confident narratif)
// ════════════════════════════════════════════════
// POST /confidence/send { pjId, prompt }
// GET  /confidence/:pjId

app.post('/confidence/send', async function(req, res) {
  const { pjId, prompt } = req.body || {}
  if (!pjId || !prompt) return res.status(400).json({ ok:false, err:'pjId + prompt requis' })

  const apiKey = process.env.ANTHROPIC_API_KEY || ''
  if (!apiKey) return res.status(500).json({ ok:false, err:'Clé API manquante' })

  const confidant = CAMPAIGN_NARRATIVE.confidant || {}
  const system = confidant.systemPrompt ||
    "Tu es un narrateur qui chuchote en privé à un PJ — voix posée, lente, phrases courtes. Maximum 3-4 phrases. Pas de salutation. Français naturel. Le ton : intime, chargé, jamais menaçant ouvertement."
  const speakerName = confidant.name || 'le confident'
  const user = "Contexte / situation : " + prompt + "\n\nÉcris ce que " + speakerName + " chuchote au PJ '" + pjId + "' en privé."

  try {
    const apiResp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 200,
        system: system,
        messages: [{ role: 'user', content: user }]
      })
    })
    const data = await apiResp.json()
    if (!data.content || !data.content[0]) return res.json({ ok:false, err: JSON.stringify(data) })
    const text = data.content[0].text

    // Stocker la confidence pour ce PJ
    const all = loadJsonFile(CONFIDENCE_FILE, {})
    all[pjId] = all[pjId] || []
    all[pjId].unshift({
      id: 'conf_' + Date.now(),
      ts: Date.now(),
      text: text,
      prompt: prompt,
      seen: false
    })
    if (all[pjId].length > 20) all[pjId] = all[pjId].slice(0, 20)
    saveJsonFile(CONFIDENCE_FILE, all)
    res.json({ ok:true, text: text })
  } catch(e) {
    console.error('Confidence error:', e)
    res.status(500).json({ ok:false, err: e.message })
  }
})

app.get('/confidence/:pjId', function(req, res) {
  const all = loadJsonFile(CONFIDENCE_FILE, {})
  const list = all[req.params.pjId] || []
  res.json({ ok:true, confidences: list })
})

app.post('/confidence/:pjId/seen/:confId', function(req, res) {
  const all = loadJsonFile(CONFIDENCE_FILE, {})
  const list = all[req.params.pjId] || []
  const c = list.find(c => c.id === req.params.confId)
  if (c) { c.seen = true; saveJsonFile(CONFIDENCE_FILE, all) }
  res.json({ ok:true })
})

// ════════════════════════════════════════════════
// FEATURE #9 — BLESSURES PERSISTANTES
// ════════════════════════════════════════════════
// POST /wounds/:pjId { label, effect, severity }
// DELETE /wounds/:pjId/:woundId
// GET  /wounds/:pjId

app.post('/wounds/:pjId', function(req, res) {
  const { label, effect, severity } = req.body || {}
  if (!label) return res.status(400).json({ ok:false, err:'label requis' })
  const all = loadJsonFile(WOUNDS_FILE, {})
  all[req.params.pjId] = all[req.params.pjId] || []
  const wound = {
    id: 'wnd_' + Date.now(),
    ts: Date.now(),
    label: String(label).slice(0, 100),
    effect: String(effect || '').slice(0, 200),
    severity: severity || 'minor'  // minor | moderate | major | permanent
  }
  all[req.params.pjId].unshift(wound)
  saveJsonFile(WOUNDS_FILE, all)
  res.json({ ok:true, wound: wound })
})

app.delete('/wounds/:pjId/:woundId', function(req, res) {
  const all = loadJsonFile(WOUNDS_FILE, {})
  all[req.params.pjId] = (all[req.params.pjId] || []).filter(w => w.id !== req.params.woundId)
  saveJsonFile(WOUNDS_FILE, all)
  res.json({ ok:true })
})

app.get('/wounds/:pjId', function(req, res) {
  const all = loadJsonFile(WOUNDS_FILE, {})
  res.json({ ok:true, wounds: all[req.params.pjId] || [] })
})

app.get('/wounds', function(req, res) {
  res.json({ ok:true, all: loadJsonFile(WOUNDS_FILE, {}) })
})

// ════════════════════════════════════════════════
// FEATURE #7 — CARNET PARTAGÉ DE SESSION
// ════════════════════════════════════════════════
// POST /notebook/entry { pjId, pjName, type, text }
// GET  /notebook?since=ts

app.post('/notebook/entry', function(req, res) {
  const { pjId, pjName, type, text } = req.body || {}
  if (!pjId || !text) return res.status(400).json({ ok:false, err:'pjId + text requis' })
  const data = loadJsonFile(NOTEBOOK_FILE, { entries: [] })
  const entry = {
    id: 'note_' + Date.now() + '_' + Math.random().toString(36).slice(2,7),
    ts: Date.now(),
    pjId: pjId,
    pjName: pjName || pjId,
    type: type || 'observation',  // observation | rumeur | indice | citation | (types custom possibles par PJ)
    text: String(text).slice(0, 1000)
  }
  data.entries = data.entries || []
  data.entries.unshift(entry)
  if (data.entries.length > 500) data.entries = data.entries.slice(0, 500)
  saveJsonFile(NOTEBOOK_FILE, data)
  res.json({ ok:true, entry: entry })
})

app.get('/notebook', function(req, res) {
  const data = loadJsonFile(NOTEBOOK_FILE, { entries: [] })
  const since = parseInt(req.query.since) || 0
  const entries = (data.entries || []).filter(e => e.ts > since)
  res.json({ ok:true, entries: entries, serverTs: Date.now() })
})

app.delete('/notebook/:entryId', function(req, res) {
  const data = loadJsonFile(NOTEBOOK_FILE, { entries: [] })
  data.entries = (data.entries || []).filter(e => e.id !== req.params.entryId)
  saveJsonFile(NOTEBOOK_FILE, data)
  res.json({ ok:true })
})

// ════════════════════════════════════════════════
// FEATURE #10 — BANQUE DE PNJ PRÉ-GÉNÉRÉS
// ════════════════════════════════════════════════
// POST /banque-pnj/generate { theme, count, contextSupp? }
// GET  /banque-pnj
// DELETE /banque-pnj/:id
// POST /banque-pnj/use/:id  (marque comme utilisé)

app.post('/banque-pnj/generate', async function(req, res) {
  const { theme, count, contextSupp } = req.body || {}
  if (!theme) return res.status(400).json({ ok:false, err:'theme requis' })
  const n = Math.min(10, Math.max(1, parseInt(count) || 5))
  const apiKey = process.env.ANTHROPIC_API_KEY || ''
  if (!apiKey) return res.status(500).json({ ok:false, err:'Clé API manquante' })

  const system = "Tu es assistant MJ pour " + CAMPAIGN_NARRATIVE.settingBlurb + ". Génère " + n + " PNJ mineurs distincts. CHAQUE PNJ au format JSON suivant, séparés par '---' :\n{\n  \"nom\": \"...\",\n  \"upp\": \"hexa 6 chars\",\n  \"role\": \"role/profession court\",\n  \"competences\": [\"comp 1 niveau\", \"comp 2 niveau\", \"comp 3 niveau\"],\n  \"personnalite\": \"1 phrase\",\n  \"accroche\": \"ce qu il offre/veut\",\n  \"secret\": \"complication\",\n  \"citation\": \"phrase typique\"\n}\nTous les PNJ doivent coller au thème : " + theme + ". Variés, crédibles, utilisables immédiatement. Français."
  const user = "Génère " + n + " PNJ pour le thème '" + theme + "'." + (contextSupp ? " Contexte : " + contextSupp : "")

  try {
    const apiResp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 3000,
        system: system,
        messages: [{ role: 'user', content: user }]
      })
    })
    const apiData = await apiResp.json()
    if (!apiData.content || !apiData.content[0]) return res.json({ ok:false, err: JSON.stringify(apiData) })

    // Parser le résultat
    const text = apiData.content[0].text
    const blocks = text.split(/\n---\n|\n---\s*$/).filter(b => b.trim())
    const pnjs = []
    blocks.forEach(b => {
      try {
        const cleaned = b.replace(/```json|```/g, '').trim()
        const m = cleaned.match(/\{[\s\S]*\}/)
        if (m) {
          const obj = JSON.parse(m[0])
          obj.id = 'pnj_' + Date.now() + '_' + Math.random().toString(36).slice(2,6)
          obj.theme = theme
          obj.generatedAt = Date.now()
          obj.used = false
          pnjs.push(obj)
        }
      } catch(e) { /* skip ce bloc */ }
    })

    // Stocker
    const data = loadJsonFile(BANQUE_PNJ_FILE, { pnjs: [] })
    data.pnjs = data.pnjs || []
    pnjs.forEach(p => data.pnjs.unshift(p))
    if (data.pnjs.length > 100) data.pnjs = data.pnjs.slice(0, 100)
    saveJsonFile(BANQUE_PNJ_FILE, data)

    res.json({ ok:true, generated: pnjs.length, pnjs: pnjs })
  } catch(e) {
    console.error('Banque PNJ error:', e)
    res.status(500).json({ ok:false, err: e.message })
  }
})

app.get('/banque-pnj', function(req, res) {
  const data = loadJsonFile(BANQUE_PNJ_FILE, { pnjs: [] })
  const theme = req.query.theme
  let pnjs = data.pnjs || []
  if (theme) pnjs = pnjs.filter(p => p.theme === theme)
  if (req.query.unused === 'true') pnjs = pnjs.filter(p => !p.used)
  res.json({ ok:true, pnjs: pnjs })
})

app.post('/banque-pnj/use/:id', function(req, res) {
  const data = loadJsonFile(BANQUE_PNJ_FILE, { pnjs: [] })
  const pnj = (data.pnjs || []).find(p => p.id === req.params.id)
  if (pnj) { pnj.used = true; pnj.usedAt = Date.now(); saveJsonFile(BANQUE_PNJ_FILE, data) }
  res.json({ ok:true })
})

app.delete('/banque-pnj/:id', function(req, res) {
  const data = loadJsonFile(BANQUE_PNJ_FILE, { pnjs: [] })
  data.pnjs = (data.pnjs || []).filter(p => p.id !== req.params.id)
  saveJsonFile(BANQUE_PNJ_FILE, data)
  res.json({ ok:true })
})

// ════════════════════════════════════════
// RPOS — Roleplaying OS (Phase 1+2 : auth + mail)
// ════════════════════════════════════════
const rpos = require('./rpos_routes');
rpos.mount(app, { loadJsonFile, saveJsonFile });

// ════════════════════════════════════════
// RPOS — Phase 3 : Chat temps réel (threads PJ↔PJ + PJ↔PNJ, typing, badge)
// Monté APRÈS rpos.mount — les vraies routes /rpos/chat/* écrasent les stubs.
// ════════════════════════════════════════
const rposChat = require('./rpos_chat');

// Résolution de getUserFromReq avec fallback défensif :
// idéalement rpos_routes.js l'expose ; sinon on reconstruit une fonction
// équivalente qui interroge l'endpoint /rpos/me en interne ne marcherait pas
// (on n'a pas la table tokens ici). Donc on log un warning explicite et on
// refuse de monter le module chat plutôt que crasher tout le serveur.
let rposGetUser = rpos.getUserFromReq;
if (typeof rposGetUser !== 'function') {
  console.warn('[RPOS-CHAT] ⚠ rpos.getUserFromReq absent — module chat NON monté.');
  console.warn('[RPOS-CHAT]   Solution : éditer rpos_routes.js, dernière ligne :');
  console.warn('[RPOS-CHAT]   module.exports = { mount, getUserFromReq };');
} else {
  rposChat.mount(app, {
    loadJsonFile,
    saveJsonFile,
    getUserFromReq: rposGetUser,
    triggerNpcChatReply: rpos.triggerNpcChatReply
  });
}

// ════════════════════════════════════════════════
// FEATURE #1 — RÉCAP SESSION PRÉCÉDENTE (IA)
// ════════════════════════════════════════════════
// POST /recap/generate { sessionNum }
// GET  /recap/current

app.post('/recap/generate', async function(req, res) {
  const apiKey = process.env.ANTHROPIC_API_KEY || ''
  if (!apiKey) return res.status(500).json({ ok:false, err:'Clé API manquante' })

  // Construire le contexte depuis l'état serveur
  const stats = loadStats()
  const moral = loadMoral()
  const chat = loadChat()
  const state = loadState()
  const session = (state.campagne_session_v1 && state.campagne_session_v1.session) || 1

  // Récents : derniers 50 messages chat crew + dernier moral snapshot + stats
  const recentChat = (chat.crew || []).slice(-50).map(m => '[' + new Date(m.ts).toLocaleTimeString('fr-FR') + '] ' + m.fromName + ': ' + m.text).join('\n')
  const lastSnap = moral.snapshots && moral.snapshots.length ? moral.snapshots[moral.snapshots.length - 1] : null
  const moralStr = lastSnap ? Object.keys(lastSnap.moral).map(k => k + ': ' + lastSnap.moral[k]).join(', ') : 'inconnu'

  const ctx = "Session " + session + "\n\nDernières interactions chat équipage :\n" + (recentChat || '(aucune)') + "\n\nMoral final : " + moralStr

  const system = "Tu es chroniqueur de campagne pour " + CAMPAIGN_NARRATIVE.settingBlurb + ". Rédige un RÉCAP COURT (3-4 phrases) de la dernière session pour un PJ qui se reconnecte. Style narratif, présent, ton sobre. Pas de spoilers MJ. Pas de jugement. Juste : ce que les PJ ont vécu/découvert/décidé. Termine par une phrase qui pose la question/situation actuelle. Français naturel."
  const user = "Contexte session précédente :\n" + ctx + "\n\nRédige le récap pour les joueurs."

  try {
    const apiResp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 500,
        system: system,
        messages: [{ role: 'user', content: user }]
      })
    })
    const apiData = await apiResp.json()
    if (!apiData.content || !apiData.content[0]) return res.json({ ok:false, err: JSON.stringify(apiData) })
    const text = apiData.content[0].text

    saveJsonFile(SESSION_RECAP_FILE, { text: text, generatedAt: Date.now(), session: session })
    res.json({ ok:true, text: text, session: session })
  } catch(e) {
    console.error('Recap error:', e)
    res.status(500).json({ ok:false, err: e.message })
  }
})

app.get('/recap/current', function(req, res) {
  res.json({ ok:true, recap: loadJsonFile(SESSION_RECAP_FILE, null) })
})

app.delete('/recap/current', function(req, res) {
  saveJsonFile(SESSION_RECAP_FILE, null)
  res.json({ ok:true })
})

// ════════════════════════════════════════════════
// FEATURE #11 — AUTO-SNAPSHOTS sur événements clés
// ════════════════════════════════════════════════
// POST /snapshot/auto { event, label }

app.post('/snapshot/auto', function(req, res) {
  const { event, label } = req.body || {}
  if (!event) return res.status(400).json({ ok:false, err:'event requis' })
  const data = loadSnapshots()
  const snapshot = {
    id: 'auto_' + event + '_' + Date.now(),
    label: 'AUTO ' + event + ' — ' + (label || new Date().toLocaleTimeString('fr-FR')),
    ts: Date.now(),
    state: loadState(),
    auto: true,
    event: event
  }
  data.list = data.list || []
  data.list.unshift(snapshot)
  if (data.list.length > 20) data.list = data.list.slice(0, 20)  // un peu plus de marge pour les autos
  saveSnapshots(data)
  console.log('Auto-snapshot:', event, snapshot.id)
  res.json({ ok:true, id: snapshot.id })
})

// ════════════════════════════════════════════════
// FEATURE #13 — REPLAY SESSION
// ════════════════════════════════════════════════
// GET /replay/timeline?since=ts&until=ts
//   Agrège : actions, jets, chat, scenes, achats, rewards en chronologie unifiée

app.get('/replay/timeline', function(req, res) {
  try {
    const since = parseInt(req.query.since) || 0
    const until = parseInt(req.query.until) || Date.now()

    const events = []

    // 1. Actions / jets
    const actions = loadActions()
    ;(actions.entries || []).forEach(a => {
      if (a.ts >= since && a.ts <= until) {
        events.push({
          ts: a.ts,
          type: 'jet',
          pjId: a.pjId,
          pjName: a.pjName || a.pjId,
          text: a.label + ' — total ' + a.total + (a.success ? ' ✓' : ' ✗') + (a.fumble ? ' [FUMBLE]' : '') + (a.exceptional ? ' [EXCEPT]' : '')
        })
      }
    })

    // 2. Chat crew
    const chat = loadChat()
    ;(chat.crew || []).forEach(m => {
      if (m.ts >= since && m.ts <= until) {
        events.push({
          ts: m.ts,
          type: 'chat',
          pjId: m.from,
          pjName: m.fromName,
          text: m.text
        })
      }
    })

    // 3. Logs de connexion (presence)
    const logs = loadLogs()
    ;(logs.entries || []).forEach(l => {
      if (l.ts >= since && l.ts <= until && l.type !== 'error') {
        events.push({
          ts: l.ts,
          type: 'log_' + l.type,
          pjId: l.pjId,
          pjName: l.pjId,
          text: l.msg
        })
      }
    })

    // 4. Public dice rolls
    const pubDice = loadJsonFile(PUBLIC_DICE_FILE, { rolls: [] })
    ;(pubDice.rolls || []).forEach(r => {
      if (r.ts >= since && r.ts <= until) {
        events.push({
          ts: r.ts,
          type: 'public_dice',
          pjId: r.pjId,
          pjName: r.pjName,
          text: '🎲 ' + r.label + ' = ' + r.total + (r.success ? ' ✓' : '')
        })
      }
    })

    // 5. Notebook entries
    const notebook = loadJsonFile(NOTEBOOK_FILE, { entries: [] })
    ;(notebook.entries || []).forEach(e => {
      if (e.ts >= since && e.ts <= until) {
        events.push({
          ts: e.ts,
          type: 'notebook_' + e.type,
          pjId: e.pjId,
          pjName: e.pjName,
          text: '📝 ' + e.text
        })
      }
    })

    // 6. Votes
    const votes = loadJsonFile(VOTES_FILE, { history: [] })
    ;(votes.history || []).forEach(v => {
      if (v.startedAt >= since && v.startedAt <= until) {
        const tally = {}
        Object.values(v.casts || {}).forEach(idx => { tally[idx] = (tally[idx] || 0) + 1 })
        const winner = Object.keys(tally).sort((a,b) => tally[b]-tally[a])[0]
        events.push({
          ts: v.startedAt,
          type: 'vote',
          pjId: 'mj',
          pjName: 'MJ',
          text: '🗳 ' + v.question + ' → ' + (winner !== undefined ? v.options[winner] : '(aucun vote)')
        })
      }
    })

    // 7. Wounds (par PJ)
    const wounds = loadJsonFile(WOUNDS_FILE, {})
    Object.keys(wounds).forEach(pjId => {
      ;(wounds[pjId] || []).forEach(w => {
        if (w.ts >= since && w.ts <= until) {
          events.push({
            ts: w.ts,
            type: 'wound',
            pjId: pjId,
            pjName: pjId,
            text: '🩹 Blessure ' + w.severity + ' : ' + w.label
          })
        }
      })
    })

    // Trier par timestamp
    events.sort((a, b) => a.ts - b.ts)

    res.json({ ok:true, events: events, count: events.length, since: since, until: until })
  } catch(e) {
    res.status(500).json({ ok:false, err: e.message })
  }
})

// ════════════════════════════════════════════════
// FEATURE #12 — EXPORT PDF compte-rendu joueurs
// ════════════════════════════════════════════════
// POST /pdf/recap-joueurs { sessionNum, narratif, jets?, handouts? }
//   Génère un HTML imprimable (le client utilise window.print() pour PDF)
//   Le serveur retourne juste le HTML structuré.

app.post('/pdf/recap-joueurs', function(req, res) {
  try {
    const { sessionNum, narratif, jets, handouts } = req.body || {}
    if (!narratif) return res.status(400).json({ ok:false, err:'narratif requis' })

    const sessionStr = String(sessionNum || 'X').padStart(2, '0')
    const dateStr = new Date().toLocaleDateString('fr-FR', { day:'numeric', month:'long', year:'numeric' })

    const html = '<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8">' +
      '<title>Compte-rendu Session ' + sessionStr + '</title>' +
      '<style>' +
      '@page { size: A4; margin: 18mm; }' +
      'body { font-family: Georgia, serif; max-width: 17cm; margin: auto; color:#1a1a1a; line-height:1.55; }' +
      'h1 { font-family: "Orbitron", sans-serif; font-size: 22px; letter-spacing: 4px; border-bottom: 2px solid #0a3a5a; padding-bottom: 8px; }' +
      'h2 { font-family: "Orbitron", sans-serif; font-size: 14px; letter-spacing: 2px; color:#0a3a5a; margin-top: 24px; border-left: 3px solid #0a3a5a; padding-left:8px; }' +
      '.meta { color: #666; font-size: 11px; margin-bottom: 18px; font-family: monospace; }' +
      '.narratif { font-size: 13px; line-height: 1.7; white-space: pre-wrap; padding: 14px 18px; background: #f6f8fa; border-left: 3px solid #0a3a5a; border-radius: 2px; }' +
      'ul { padding-left: 22px; }' +
      'li { margin-bottom: 4px; font-size: 12px; }' +
      '.jet-success { color: #1a7a3a; }' +
      '.jet-fumble { color: #a01010; font-weight: bold; }' +
      '.handout { background: #fff8e0; border: 1px dashed #c0a050; padding: 8px 12px; margin: 6px 0; border-radius:2px; font-size:11px; }' +
      'footer { margin-top: 32px; font-size: 9px; color: #888; text-align: center; border-top: 1px solid #ddd; padding-top: 8px; }' +
      '</style></head><body>' +
      '<h1>' + (process.env.CAMPAIGN_NAME || 'Campagne') + ' — Session ' + sessionStr + '</h1>' +
      '<div class="meta">' + dateStr + ' · ' + (process.env.CAMPAIGN_SETTING || 'Mongoose Traveller 2e') + '</div>' +
      '<h2>Récit de la session</h2>' +
      '<div class="narratif">' + narratif.replace(/</g, '&lt;') + '</div>'

    let body = ''
    if (jets && jets.length) {
      body += '<h2>Jets marquants</h2><ul>'
      jets.slice(0, 20).forEach(j => {
        const cls = j.fumble ? 'jet-fumble' : (j.success ? 'jet-success' : '')
        body += '<li class="' + cls + '"><strong>' + (j.pjName || '?') + '</strong> — ' + (j.label || '?') + ' = <strong>' + (j.total || '?') + '</strong>' + (j.success ? ' ✓' : '') + (j.fumble ? ' (FUMBLE)' : '') + (j.exceptional ? ' (EXCEPTIONNEL)' : '') + '</li>'
      })
      body += '</ul>'
    }

    if (handouts && handouts.length) {
      body += '<h2>Documents reçus</h2>'
      handouts.forEach(h => {
        body += '<div class="handout"><strong>' + (h.id || '?') + '</strong> — ' + (h.titre || '?') + (h.classification ? ' <em>(' + h.classification + ')</em>' : '') + '</div>'
      })
    }

    const finalHtml = html + body + '<footer>Compte-rendu généré le ' + new Date().toLocaleString('fr-FR') + '</footer></body></html>'
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.send(finalHtml)
  } catch(e) {
    res.status(500).json({ ok:false, err: e.message })
  }
})

// ════════════════════════════════════════════════════════════════
// FIN FEATURES 13-PACK
// ════════════════════════════════════════════════════════════════

// Initialiser les tokens au boot
getOrInitTokens()

// ════════════════════════════════════════════════════
// AUTO-TICK BOURSE BANKING (Phase 2)
// ────────────────────────────────────────────────────
// Effectue un "tick journalier doux" (amplitude divisée par 3)
// sur toutes les actions du marche stocke dans state['campagne_banking_v1'].
// Permet a la bourse de vivre meme entre 2 sessions hebdo.
//
// Frequence : toutes les 24h IRL.
// Skipped si:
//   - cle campagne_banking_v1 absente (banking pas encore initialise)
//   - pause.active === true (pause narrative MJ)
//   - banking.autoTickDisabled === true (toggle MJ)
//
// L'algorithme suit la meme logique que tickStockMarket() cote client :
// gaussienne approchee + mean-reversion vers baseline + volatilite dynamique.
// ════════════════════════════════════════════════════
function applyAutoTickServer() {
  enqueueSave(function(all) {
    if (!all['campagne_banking_v1']) return { ok:false, reason:'banking_not_initialized' }
    var bnk = all['campagne_banking_v1']
    if (bnk.autoTickDisabled) return { ok:false, reason:'auto_tick_disabled' }

    // Skip si pause narrative active
    try {
      if (typeof loadPause === 'function') {
        var p = loadPause()
        if (p && p.active) return { ok:false, reason:'paused' }
      }
    } catch(e){}

    var now = Date.now()
    if (!bnk.stockMarket) return { ok:false, reason:'no_stockMarket' }
    if (!Array.isArray(bnk.stockHistory)) bnk.stockHistory = []

    var ampTable = [0.10, 0.20, 0.35, 0.50, 0.70]
    var stocksTouched = 0

    Object.keys(bnk.stockMarket).forEach(function(code) {
      var s = bnk.stockMarket[code]
      if (!s.volatilityBase) s.volatilityBase = s.volatility || 1
      if (!Array.isArray(s.recentMoves)) s.recentMoves = []

      // Amplitude divisee par 3 pour soft tick
      var ampMax = ampTable[Math.min(4, Math.max(0, (s.volatility||1)-1))] / 3

      // Gaussienne approchee
      var r = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5
      // Mean-reversion 5%
      var gap = (s.baseline - s.price) / Math.max(1, s.price)
      var revPull = gap * 0.05

      var pct = r * ampMax + revPull
      var newPrice = Math.max(1, s.price * (1 + pct))
      s.price = Math.round(newPrice * 100) / 100
      s.lastChange = pct

      // Volatilite dynamique
      s.recentMoves.push(Math.abs(pct))
      if (s.recentMoves.length > 5) s.recentMoves = s.recentMoves.slice(-5)
      if (s.recentMoves.length >= 3) {
        var avgRecent = s.recentMoves.reduce(function(a,b){return a+b}, 0) / s.recentMoves.length
        var threshold = ampTable[Math.min(4, Math.max(0, (s.volatilityBase||1)-1))]
        if (avgRecent > threshold * 0.65 && s.volatility < 5) {
          s.volatility = Math.min(5, s.volatility + 1)
        } else if (avgRecent < threshold * 0.20 && s.volatility > s.volatilityBase) {
          s.volatility = Math.max(s.volatilityBase, s.volatility - 1)
        }
      }

      bnk.stockHistory.unshift({
        ts: now, code: code, price: s.price, pct: pct,
        auto: true, reason: 'auto_daily_server'
      })
      stocksTouched++
    })

    // Trim historique
    if (bnk.stockHistory.length > 400) bnk.stockHistory = bnk.stockHistory.slice(0, 400)
    bnk.lastTickTs = now
    bnk.lastAutoTickTs = now

    return { ok:true, touched:stocksTouched }
  }).then(function(res) {
    if (res.ok && res.payload && res.payload.ok) {
      console.log('[banking] auto-tick journalier appliqué · ' + res.payload.touched + ' actions')
    } else if (res.payload) {
      // Skip silencieux dans les cas attendus (paused, not initialized)
      var reason = res.payload.reason || 'unknown'
      if (reason !== 'paused' && reason !== 'banking_not_initialized') {
        console.log('[banking] auto-tick skip : ' + reason)
      }
    }
  }).catch(function(e) {
    console.error('[banking] auto-tick erreur :', e && e.message)
  })
}

// Premier lancement 2 minutes apres le boot (laisse le serveur stabiliser)
setTimeout(applyAutoTickServer, 2 * 60 * 1000)
// Puis toutes les 24h
setInterval(applyAutoTickServer, 24 * 60 * 60 * 1000)
// ════════════════════════════════════════════════════

console.log('ANTHROPIC_API_KEY présente:', !!process.env.ANTHROPIC_API_KEY)
console.log('Clé (5 premiers chars):', (process.env.ANTHROPIC_API_KEY||'').substring(0,8))
app.listen(PORT, function() {
  console.log('Farhold OS State Server — port ' + PORT)
})
