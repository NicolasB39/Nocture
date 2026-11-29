const TOMB_TTL = 1.5552e10;
// Une histoire GitHub jamais jouée n'est pas synchronisée (chaque appareil en crée une vide). Vidée exprès
// pour recommencer (reset), elle l'est : sinon la version distante remettrait les anciens messages.
export const syncable = s => !(s.remote && !(s.messages ? s.messages.length : s.n) && !s.reset);

// Identifiant de la copie « (conflit) » d'une version perdante : tiré de cette version, il est le même sur
// chaque appareil qui voit le conflit, et la copie n'est faite qu'une fois.
const copyId = lose => lose.id + '-c' + lose.updated.toString(36);

export function merge(loc, rem, t1, t2, { seen = {}, now = Date.now(), nid = copyId } = {}) {
  const tomb = { ...t1 };
  let up = false;
  for (const k in t2) if ((t2[k] || 0) > (tomb[k] || 0)) tomb[k] = t2[k];
  for (const k in tomb) if ((t2[k] || 0) < tomb[k]) up = true;
  for (const k in tomb)
    if (now - tomb[k] > TOMB_TTL) {
      delete tomb[k];
      up = true;
    }
  const L = new Map(loc.filter(syncable).map(s => [s.id, s])),
    R = new Map(rem.filter(syncable).map(s => [s.id, s]));
  const keep = [],
    toLocal = [],
    delLocal = [],
    copies = [],
    next = {};
  for (const id of new Set([...L.keys(), ...R.keys()])) {
    const l = L.get(id),
      r = R.get(id),
      p = !r || (l && l.updated >= r.updated) ? l : r;
    if ((tomb[id] || 0) >= p.updated) {
      // Supprimée ailleurs, mais jouée ici depuis la dernière synchronisation (tours jamais envoyés, par exemple
      // pendant un jeton expiré) : ces tours sont gardés dans une copie « (conflit) » avant la suppression.
      const cid = l && nid(l);
      if (l && seen[id] != null && l.updated > seen[id] && !L.has(cid) && !R.has(cid)) {
        const c = { ...l, id: cid, name: l.name + ' (conflit)', updated: now };
        keep.push(c);
        toLocal.push(c);
        copies.push([c, l.id, false]);
        next[c.id] = c.updated;
        up = true;
      }
      if (l) delLocal.push(id);
      if (r) up = true;
      continue;
    }
    // Divergence : les deux versions ont bougé depuis la dernière synchronisation. Sans repère (premier
    // passage de cet appareil, autre dépôt, import), deux versions différentes divergent aussi : rien ne dit
    // que l'une prolonge l'autre, la perdante est gardée en copie plutôt qu'écrasée.
    const base = seen[id],
      lose = p === l ? r : l,
      cid = lose && nid(lose);
    if (l && r && l.updated !== r.updated && (base == null || (l.updated > base && r.updated > base)) && !L.has(cid) && !R.has(cid)) {
      const c = { ...lose, id: cid, name: lose.name + ' (conflit)', updated: now };
      keep.push(c);
      toLocal.push(c);
      copies.push([c, lose.id, lose === r]);
      next[c.id] = c.updated;
      up = true;
    }
    keep.push(p);
    next[id] = p.updated;
    if (p === r && (!l || r.updated > l.updated)) toLocal.push(r);
    if (p === l && (!r || l.updated > r.updated)) up = true;
  }
  return { keep, toLocal, delLocal, copies, tomb, up, seen: next };
}
