// Lecture d'un scénario GitHub (scenarios.js, loadCtx) sur de vrais fichiers : en-têtes du lorebook (mots-clés avec
// joker, priorité, toujours) et des fiches (résumé, toujours, mots-clés). Si cette lecture cassait, tout le
// lorebook de tous les scénarios disparaîtrait sans autre test pour le voir.
import './stub.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCtx } from '../js/scenarios.js';
import { app, ctx } from '../js/state.js';

test('lorebook et fiches : en-têtes lus, mots-clés sans accents ni casse, joker, entrée sans déclencheur écartée', async () => {
  const b = 'scenarios/S/',
    F = {
      [b + 'systeme.md']: 'Prompt.',
      [b + 'lorebook/foret.md']: 'Mots-clés : Forêt*, Léa\nPriorité : 2\nLa forêt de Brumeval.',
      [b + 'lorebook/regles.md']: 'toujours: oui\nRègle du monde.',
      [b + 'lorebook/vide.md']: '\nmots-clés: rien\nSans en-tête lu : le texte commence par une ligne vide.',
      [b + 'personnages/Léa/fiche.md']: 'résumé: Une archère\ntoujours: oui\nmots-clés: l’archère, Léa la rousse\n\n# Léa\nElle tire juste.'
    },
    tree = Object.keys(F);
  globalThis.fetch = async u =>
    u == 'index.json' ? { ok: true, json: async () => tree } : { ok: true, text: async () => F[decodeURI(u)] ?? '' };
  app.cur = { remote: true, folder: 'S' };
  await loadCtx();

  const foret = ctx.lore.find(e => e.text.startsWith('La forêt'));
  assert.ok(foret, 'entrée à mots-clés lue');
  assert.equal(foret.pr, 2);
  assert.ok(foret.keys[0].test('les forets sombres'), 'joker et accents');
  assert.ok(foret.keys[1].test('lea arrive'), 'mot sans accent');
  assert.ok(!foret.keys[1].test('leandre'), 'mot entier sans joker');
  assert.ok(ctx.lore.find(e => e.text == 'Règle du monde.')?.always, 'toujours: oui');
  assert.equal(ctx.lore.length, 2, 'une entrée sans en-tête lu ni « toujours » est écartée');

  const lea = ctx.chars.find(c => c.name == 'Léa');
  assert.equal(lea.sum, 'Une archère');
  assert.equal(lea.always, true);
  assert.ok(lea.text.includes('Elle tire juste.'));
  assert.ok(lea.keys.some(k => k.test('l’archere vise')), 'mot-clé de la fiche');
});
