import { chat, cold, keepWarm, lastTurn, lastWarmable, SUM_START, summarize, summing, waitMsg, WARM_AT } from './ai.js';
import { sync } from './backup.js';
import { face } from './cast.js';
import { costOf, priceOf } from './cost.js';
import { noRolls, withRoll } from './dice.js';
import { bodyOf, fr, keepImgs, lastEtat, lieuTag, liveText, paintLive, passageLieu, setBody, split } from './format.js';
import { passage } from './passage.js';
import { buildInfo, inScene, statFields, statOn } from './prompt.js';
import { modelOf } from './protocol.js';
import { decorNow, momentNow } from './scene.js';
import { app, ctx, S } from './state.js';
import { loadCtx } from './scenarios.js';
import { save } from './store.js';
import { $, cap, dlg, el, err, fit, LS, msgEl } from './util.js';
import { far, liveEnd, liveScene, navView, newShow, render, tail, unseen } from './view.js';

// Envoi d'un tour : appel au modèle, affichage progressif, erreurs, maintien du cache, zone de saisie.
export async function regenHint() {
  if (app.busy || $('#dq').open) return;
  const h = await dlg('Régénérer avec une indication', {
    m: 'Pour cette réponse seulement : l’indication n’est pas gardée dans l’histoire.',
    v: '',
    ph: 'Plus court, plus sombre, fais parler Elias…',
    ok: 'Régénérer'
  });
  if (h !== null && !app.busy) regen(h);
}
// Début de séance : le cache de Claude a expiré (rien envoyé ni relancé pour cette histoire depuis sa durée de
// vie), le premier envoi réécrira donc tout le prompt. C'est le moment de faire avancer la mémoire jusqu'à
// SUM_KEEP messages gardés (summarize, ai.js) : la réécriture porte directement le prompt raccourci, et la mise à
// jour ne coûte qu'un appel au modèle de mémoire. Lancé à l'ouverture de l'histoire ; l'envoi l'attend au plus
// SUM_WAIT.
const SUM_WAIT = 30000;
export const sessionSum = (s, old) =>
  s.messages.length - s.mem.upto >= SUM_START && cold(s, old)
    ? summarize(s, true)
    : null;
function setBusy(b) {
  app.busy = b;
  $('#send').hidden = b;
  $('#stop').hidden = !b;
  err('');
}
export async function ask(old, cont, hint) {
  const s = app.cur,
    again = cont ? () => ask(null, true) : old ? () => regen(hint) : () => ask(null, false, hint),
    // Réessayer n'a de sens que si le fil finit encore comme au départ : tour du joueur à envoyer, ou
    // réponse à continuer (le joueur a pu supprimer ou modifier des messages entre-temps).
    still = cont ? () => s.messages.at(-1)?.role == 'assistant' : old ? () => true : () => s.messages.at(-1)?.role == 'user';
  if (!S.key) {
    if (old) s.messages.push(old);
    render();
    err("Ajoutez une clé API dans les Réglages de l'application (menu « … » en haut).", 1);
    return;
  }
  // Scénario GitHub dont le prompt n'a pas pu être lu (supprimé, ou GitHub en panne) : rien ne part, le récit
  // sortirait de son monde. Réessayer relit le scénario.
  if (s.remote && !ctx.system) {
    if (old) s.messages.push(old);
    render();
    err('Prompt du scénario introuvable (scenarios/' + s.folder + '/systeme.md) : rien n’est envoyé.', 1, {
      label: 'Réessayer',
      fn: () => app.cur === s && loadCtx().then(() => app.cur === s && !app.busy && still() && again())
    });
    return;
  }
  setBusy(true);
  warmStop();
  $('#gst').textContent = 'Réponse en cours.';
  const t0 = Date.now();
  let msg = '',
    refused = false,
    cut = false,
    part = false,
    raf = 0,
    pend = ['', false],
    dl = decorNow(s.messages),
    lieu = '',
    // Écran de passage (passage.js, règle dans passageLieu) : état d'avant et réponse régénérée, pris au départ.
    e0 = lastEtat(s.messages),
    o0 = old?.state;
  const z = { fl: 0, fn: 0, ft: '' },
    // Attente : le personnage en scène « réfléchit », sur des lignes fantômes. Un seul nœud, réutilisé à
    // chaque image, pour ne pas recharger l'avatar.
    who = inScene(s.messages.slice(-6))[0],
    wt = el(
      'div',
      { class: 'wt' },
      el('div', { class: 'wth' }, who && face(who), el('span', { class: 'act' })),
      el('div', { class: 'wts', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'))
    );
  const paint = () => {
    raf = 0;
    if (app.cur !== s || !pend) return;
    const [t, th] = pend;
    const m = $('#msgs');
    let e = document.querySelector('#live');
    if (!e) {
      const end = !far();
      e = el('div', { class: 'm assistant', id: 'live', data: { mo: momentNow(s.messages) } }, el('div', { class: 'b' }));
      $('#mfoot').before(e);
      if (end) m.scrollTop = m.scrollHeight;
    }
    // Lieu annoncé en tête : la scène s'installe avant le texte (intertitre, lettrine, décor).
    const lt = !cont && lieuTag(t);
    if (lt && lt != lieu) {
      dl = liveScene((lieu = lt));
      if (passageLieu(t, e0, o0)) passage({ lieu, d: dl, mo: e.dataset.mo });
    }
    const v = liveText(t.trim()),
      sec = Math.round((Date.now() - t0) / 1000);
    if (!v)
      wt.querySelector('.act').textContent =
        (who ? fr(who.name + ' réfléchit…') : 'Réflexion…') + (sec > 2 || th ? ' ' + sec + ' s' : '');
    paintLive(e.firstChild, v, z, v ? null : wt, dl);
    navView();
    if (unseen(e)) newShow('Réponse en cours');
  };
  const live = (t, th) => {
    pend = [t, th];
    if (!raf) raf = requestAnimationFrame(paint);
  };
  paint();
  const tick = setInterval(() => {
    if (!pend[0] && !raf) paint();
  }, 1000);
  try {
    const ac = (app.ctl = new AbortController()),
      // Mise à jour de la mémoire en cours (lancée au tour précédent) : attendue elle aussi, sinon ce tour
      // réécrirait le cache avec une mémoire à moitié avancée, et le suivant encore avec la mémoire finale.
      sp = sessionSum(s, old) || (summing(s.id) ? summarize(s) : null);
    // Début de séance : la mémoire avance d'abord (au plus SUM_WAIT ; Arrêter coupe l'attente).
    if (sp) {
      err('Mise à jour de la mémoire avant l’envoi…');
      await Promise.race([
        sp,
        new Promise(r => {
          setTimeout(r, SUM_WAIT);
          ac.signal.addEventListener('abort', r, { once: true });
        })
      ]);
      if (app.cur === s) err('');
    }
    const info = buildInfo(s, cont, hint);
    const r = await chat(info.msgs, {
      ac,
      od: live,
      model: modelOf(s),
      effort: s.effort || 'low',
      primary: true,
      kind: cont ? 'continuer' : hint ? 'indication' : old ? 'régénérer' : 'tour',
      sid: s.id,
      onWait: (w, why) => {
        if (app.cur !== s) return;
        if (w) {
          const t = waitMsg(w, why);
          err(cap(t));
        } else {
          err('');
          live('');
        }
      }
    });
    const out = r.t;
    cut = r.cut;
    part = !!r.partial;
    const p2 = split(out, !s.noChoices, statOn(s) && statFields(s));
    p2.content = noRolls(p2.content);
    // Rien à raconter (réponse arrêtée juste après l'annonce du lieu, ou réduite à l'état) : un message vide
    // ferait refuser les tours suivants. Échec, avec Réessayer, et l'ancienne réponse remise en place.
    if (!cont && !p2.content) throw new Error('réponse vide : aucun texte de récit reçu');
    let st0 = '';
    if (cont) {
      const m = s.messages.at(-1);
      st0 = JSON.stringify(m.state);
      // Pas d'espace ajoutée au milieu d'une demande de jet coupée (« <jet>Adresse, diff » + « icile</jet> »).
      // Une suite sans état ni choix garde ceux du message.
      // Changements de l'inventaire et des liens : ceux du début et ceux de la suite.
      const cat = k => (m[k] || p2[k] ? [...(m[k] || []), ...(p2[k] || [])] : undefined);
      setBody(m, {
        choices: m.choices,
        state: m.state,
        ...p2,
        inv: cat('inv'),
        links: cat('links'),
        content: m.content.trimEnd() + (/^[\s.,;:!?…»)]/.test(p2.content) || /<jet>[^<]*$/i.test(m.content) ? '' : ' ') + p2.content
      });
      if (m.alts) m.alts[m.ai] = bodyOf(m);
    } else {
      const base = old?.role == 'assistant' ? old.alts || [bodyOf(old)] : null,
        al = base ? [...base, p2].slice(-10) : null;
      s.messages.push(
        al
          ? { role: 'assistant', ...p2, alts: al, ai: al.length - 1, t: Date.now() }
          : { role: 'assistant', ...p2, t: Date.now() }
      );
    }
    old = null;
    // Nouvel état : ses changements s'animent une fois à l'affichage (render, view.js). Après « Continuer »,
    // seulement si l'état a changé.
    if (p2.state && JSON.stringify(p2.state) !== st0) app.fresh = { id: s.id, i: s.messages.length - 1, at: Date.now() };
    await save(s);
  } catch (e) {
    msg = e.message;
    // Refus : renvoyer la même requête serait refusé de même ; on propose de reformuler ou d'orienter la scène.
    refused = !!e.refusal;
    if (refused)
      msg += cont ? '. Régénérez la réponse, ou reformulez votre tour.' : '. Reformulez votre tour, ou orientez la scène avec une indication.';
    if (old) s.messages.push(old);
    // Un résumé fini pendant le tour n'a rien enregistré (persist, ai.js) : on le fait ici.
    await save(s).catch(() => {});
  }
  // Coût du tour, refus compris (facturé) ; rien si la requête n'a pas abouti.
  const lt = lastTurn();
  app.turn = lt && { id: s.id, e: lt.e, cost: costOf(lt.e, priceOf(lt.key)) };
  clearInterval(tick);
  cancelAnimationFrame(raf);
  pend = null;
  liveEnd();
  const lv = document.querySelector('#live');
  setBusy(false);
  if (app.cur === s) {
    err(
      msg ||
        (part
          ? 'Réponse interrompue : le texte reçu est conservé. Continuez (double chevron) ou régénérez.'
          : cut
            ? 'Réponse coupée par le plafond de longueur (réflexion comprise). Continuez ou régénérez ; si ça se répète, baissez l’effort dans les réglages de l’histoire.'
            : ''),
      !!msg,
      msg &&
        (!refused
          ? {
              label: 'Réessayer',
              fn: () => {
                if (!app.busy && app.cur === s && still()) again();
              }
            }
          : !cont && {
              label: 'Indication…',
              fn: () => {
                if (!app.busy && app.cur === s && still()) regenHint();
              }
            })
    );
    $('#gst').textContent = msg ? 'Échec : ' + msg : 'Réponse reçue.';
    // Repère : le message juste avant la réponse (en général le tour du joueur). Le rendu final peut retirer
    // des messages par le haut (longue histoire : seuls les app.LIM derniers sont affichés), une position de
    // défilement absolue ferait alors sauter l'écran vers la fin ; on garde ce message à sa place.
    let an = lv?.previousElementSibling;
    while (an && !an.matches('.m[data-i]')) an = an.previousElementSibling;
    const m = $('#msgs'),
      y = m.scrollTop,
      ai = an?.dataset.i,
      at = an?.getBoundingClientRect().top,
      // Position de la réponse à l'écran, et son intertitre s'il était déjà là (lieu annoncé en tête).
      top = lv?.getBoundingClientRect().top,
      had = !!lv?.previousElementSibling?.matches('.scene');
    render();
    const fin = lv && !msg && msgEl(s.messages.length - 1);
    if (fin) keepImgs(lv, fin);
    lv?.remove();
    const sc = fin?.previousElementSibling,
      nsc = !!sc?.matches('.scene') && !had;
    m.scrollTop = y;
    const a2 = ai != null && msgEl(ai);
    if (a2) m.scrollTop += Math.round(a2.getBoundingClientRect().top - at);
    // Lieu connu seulement à la fin : l'intertitre arrive en fondu au-dessus de la réponse, et le défilement
    // compense sa hauteur pour que le texte en cours de lecture ne bouge pas. Sa hauteur seule : le message
    // du joueur, qui n'est plus le dernier, raccourcit aussi (barre d'actions rangée à côté de la bulle), et
    // caler la réponse sur sa place d'avant ferait descendre tout le fil d'autant.
    if (nsc && top < m.getBoundingClientRect().bottom)
      m.scrollTop += fin.getBoundingClientRect().top - sc.getBoundingClientRect().top;
    if (nsc) sc.classList.add('in');
    if (!msg && unseen(tail())) newShow('Nouveau message');
    else $('#newm').hidden = true;
  } else lv?.remove();
  if (!msg) {
    warmN = 0;
    warmArm(s);
    summarize(s);
  }
  if (app.cur !== s && LS.get('bkd')) sync();
}
// Maintien du cache Claude pendant les pauses (keepWarm, ai.js) : une relance peu avant l'échéance des
// 5 minutes, au plus WARM_N d'affilée sans nouvel envoi (une vingtaine de minutes), seulement tant que la
// conversation est ouverte et la page visible. Inutile avec le cache d'une heure.
const WARM_N = 3;
let warmT = 0,
  warmN = 0,
  warmS = null;
function warmStop() {
  clearTimeout(warmT);
  warmT = 0;
}
function warmArm(s) {
  warmStop();
  warmS = s;
  const L = lastWarmable();
  if (!L || S.warm === false || S.c1h || warmN >= WARM_N) return;
  const age = Date.now() - L.at;
  if (age >= 295000) return;
  warmT = setTimeout(async () => {
    warmT = 0;
    // Minuteur tiré en retard (mise en veille) : le cache a déjà expiré, la relance l'écrirait au lieu de le relire.
    if (app.busy || app.cur !== s || $('#chat').hidden || document.hidden || Date.now() - (lastWarmable()?.at || 0) >= 295000) return;
    warmN++;
    if (await keepWarm()) warmArm(s);
  }, Math.max(0, WARM_AT - age));
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && warmS && app.cur === warmS && !warmT && !app.busy) warmArm(warmS);
});
export async function regen(hint) {
  if (app.busy) return;
  const old = app.cur.messages.at(-1)?.role == 'assistant' ? app.cur.messages.pop() : null;
  render(true);
  ask(old, false, hint);
}
$('#send').onclick = async () => {
  const t = $('#inp').value.trim();
  if (!t || app.busy) return;
  // Verrou posé avant l'enregistrement : un double toucher pendant l'attente enverrait deux fois le tour.
  app.busy = true;
  const pv = app.cur.messages.at(-1),
    { alts, ai } = pv || {},
    n = app.cur.messages.length;
  try {
    $('#inp').value = '';
    fit();
    LS.del('draft:' + app.cur.id);
    if (alts) {
      delete pv.alts;
      delete pv.ai;
    }
    app.cur.messages.push({ role: 'user', content: withRoll(t, app.cur), t: Date.now() });
    // Fenêtre agrandie (saut du Sommaire, messages précédents) : ramenée à 50, le fil revient en bas de toute façon.
    if (app.LIM > 50) app.LIM = 50;
    // Si ce tour contient un jet, le dé sera lancé à l'affichage (view.js, throwDie).
    app.thrown = { i: app.cur.messages.length - 1, at: Date.now() };
    await save();
  } catch (e) {
    // Enregistrement refusé (stockage plein) : tout revient comme avant l'envoi (tour retiré, variantes de la
    // réponse remises, texte dans la zone de saisie et dans le brouillon), avec l'erreur, au lieu de disparaître
    // sans un mot.
    app.cur.messages.length = n;
    if (alts) Object.assign(pv, { alts, ai });
    app.thrown = null;
    $('#inp').value = t;
    fit();
    LS.set('draft:' + app.cur.id, t);
    render();
    err(e.message, 1);
    return;
  } finally {
    app.busy = false;
  }
  render(true);
  ask();
};
$('#stop').onclick = () => app.ctl?.abort('stop');
$('#inp').oninput = () => {
  LS.set('draft:' + app.cur.id, $('#inp').value);
  fit();
};
$('#inp').onkeydown = e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key == 'Enter' && !e.shiftKey && matchMedia('(pointer:fine)').matches) {
    e.preventDefault();
    $('#send').click();
  }
};
$('#ast').onclick = () => {
  const t = $('#inp'),
    a = t.selectionStart,
    b = t.selectionEnd,
    v = t.value;
  t.value = v.slice(0, a) + '*' + v.slice(a, b) + '*' + v.slice(b);
  t.focus();
  t.setSelectionRange(a + 1, b + 1);
  t.dispatchEvent(new Event('input'));
};
