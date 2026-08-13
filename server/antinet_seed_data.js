// ============================================================
// Données de seed Antinet — SOURCE UNIQUE, partagée entre :
//   - seed_antinet.js (script CLI : docker exec ... node seed_antinet.js)
//   - POST /api/antinet/seed-basics (bouton "🌱 Fiches de base" dans l'UI)
// Modifier le contenu du seed ICI seulement — les deux points d'entrée
// resteront automatiquement synchronisés.
//
// IDEMPOTENT : si une fiche du même titre existe déjà, elle est ignorée
// (jamais écrasée). Peut donc être relancé sans risque, autant de fois
// que voulu, depuis le CLI ou depuis le bouton.
//
// Ce fichier contient un jeu d'exemple générique pour illustrer le
// pattern (PJ, lore, PNJ, fils narratifs, liens wiki [[...]], stubs
// pointant vers d'autres pages du système). Remplace SEED_DATA par le
// contenu de ta propre campagne avant de lancer le seed pour de vrai.
// ============================================================

const PTR_EXAMPLE = "\n\n📎 Texte complet : voir la page dédiée de ton système (ex: mj/pnj.html).";

const SEED_DATA = [
  // ---- PJ (exemple) ----
  { titre: 'Alice', type: 'npc', tags: ['pj'],
    contenu: "PJ — couleur d'accent cyan #00c8ff dans l'interface." },
  { titre: 'Bob Ashford', type: 'npc', tags: ['pj'],
    contenu: "PJ — couleur d'accent ambre #ffaa00." },
  { titre: 'Corin Vale', type: 'npc', tags: ['pj'],
    contenu: "PJ — couleur d'accent orange #ff8040." },
  { titre: 'Dr. Selene Rho', type: 'npc', tags: ['pj'],
    contenu: "PJ — couleur d'accent vert #00ff88." },
  { titre: 'Finn Okoro', type: 'npc', tags: ['pj', 'scout'],
    contenu: "PJ — Scout, couleur d'accent rouge corail #e04060. Exemple d'arc personnel lié à un fil narratif, qui recoupe [[Faction Exemple]]." },

  // ---- Lore (exemple — pattern de stub avec lien vers une page dédiée) ----
  { titre: 'Faction Exemple', type: 'lore', tags: ['faction', 'antagoniste'],
    contenu: "Organisation antagoniste de démonstration. Opère via l'intermédiaire [[Contact Exemple]]." + PTR_EXAMPLE },

  // ---- PNJ (exemple) ----
  { titre: 'Contact Exemple', type: 'npc', tags: ['intermediaire'],
    contenu: "Intermédiaire liée à [[Faction Exemple]]. Convoque les PJ pour [[Mission Exemple]]." + PTR_EXAMPLE },

  // ---- Fils narratifs / missions (exemple — tag mission-<id> = clé stable
  //      pour la mise à jour auto via les hooks focus/archive/edit de server.js) ----
  { titre: 'Mission Exemple', type: 'thread', tags: ['mission-active', 'mission-exemple'],
    contenu: "Exemple de fil de mission. [[Contact Exemple]] convoque les PJ pour une mission de démonstration. Remplace ce contenu par ta propre intrigue." },
];

/**
 * Insère idempotemment SEED_DATA dans le tableau `notes` fourni (muté en
 * place, comme le fait déjà le reste du code Antinet). Ne touche jamais
 * une fiche dont le titre existe déjà. Résout les liens [[...]] une fois
 * toutes les fiches en place.
 * Retourne { added, total, notesCount }.
 */
function applySeed(notes) {
  const existingTitles = new Set(notes.map(n => (n.titre || '').trim().toLowerCase()));

  let maxNum = 0;
  notes.forEach(n => { const m = /^n(\d+)$/.exec(n.id || ''); if (m) maxNum = Math.max(maxNum, +m[1]); });
  function nextId() { return 'n' + String(++maxNum).padStart(4, '0'); }

  let added = 0;
  for (const s of SEED_DATA) {
    if (existingTitles.has(s.titre.trim().toLowerCase())) continue; // ne jamais écraser une fiche existante
    const now = new Date().toISOString();
    notes.push({
      id: nextId(), titre: s.titre, type: s.type, contenu: s.contenu,
      tags: s.tags, liens: [], cree: now, modifie: now
    });
    added++;
  }

  // Résolution des liens [[...]] une fois toutes les fiches en place
  // (y compris les fiches déjà existantes, au cas où un nouveau lien cible s'ajoute).
  const re = /\[\[([^\]]+)\]\]/g;
  notes.forEach(n => {
    const found = new Set();
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(n.contenu || '')) !== null) {
      const t = m[1].trim().toLowerCase();
      const cible = notes.find(x => (x.titre || '').trim().toLowerCase() === t);
      if (cible) found.add(cible.id);
    }
    n.liens = Array.from(found);
  });

  return { added, total: SEED_DATA.length, notesCount: notes.length };
}

module.exports = { SEED_DATA, applySeed };
