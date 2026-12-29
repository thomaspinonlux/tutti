import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConducteurDecompte, type EtatDecompte } from './decompteMinuit.js';

const attendre = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function banc(dejaEnPause = false): {
  c: ConducteurDecompte;
  journal: string[];
  partie: { pause: boolean };
} {
  const journal: string[] = [];
  const partie = { pause: dejaEnPause };
  const c = new ConducteurDecompte(
    {
      pauser: async () => {
        if (partie.pause) return false;
        partie.pause = true;
        journal.push('pause');
        return true;
      },
      reprendre: async () => {
        partie.pause = false;
        journal.push('reprise');
      },
      diffuser: (_s: string, e: EtatDecompte | null) => journal.push(e ? 'etat' : 'fin'),
    },
    200,
    300,
  );
  return { c, journal, partie };
}

test('décompte : pause avant minuit, reprise seule après', async () => {
  const { c, journal, partie } = banc();
  c.programmer('s', Date.now() + 400);
  await attendre(100);
  assert.equal(partie.pause, false, 'rien ne change avant le début');
  await attendre(200);
  assert.equal(partie.pause, true);
  await attendre(550);
  assert.equal(partie.pause, false);
  assert.equal(c.lire('s'), null);
  assert.deepEqual(journal, ['etat', 'pause', 'fin', 'reprise']);
});

test('décompte : la pause de l’animateur n’est pas levée', async () => {
  const { c, journal, partie } = banc(true);
  c.programmer('s', Date.now() + 250);
  await attendre(700);
  assert.equal(partie.pause, true);
  assert.deepEqual(journal, ['etat', 'fin']);
});

test('décompte : garder la pause, puis reprendre à la main', async () => {
  const { c, partie } = banc();
  c.programmer('s', Date.now() + 250);
  await attendre(300);
  assert.equal(c.garderPause('s')?.reprise, null);
  await attendre(500);
  assert.equal(partie.pause, true, 'plus de reprise automatique');
  assert.ok(c.lire('s'));
  await c.arreter('s');
  assert.equal(partie.pause, false);
  assert.equal(c.lire('s'), null);
});

test('décompte : annulé avant le début, la partie n’est jamais touchée', async () => {
  const { c, journal } = banc();
  c.programmer('s', Date.now() + 400);
  await c.arreter('s');
  await attendre(500);
  assert.deepEqual(journal, ['etat', 'fin']);
});

test('décompte : un morceau lancé pendant le décompte est remis en pause', async () => {
  const { c, partie } = banc();
  c.programmer('s', Date.now() + 220);
  await attendre(60);
  partie.pause = false; // track:start relâche la pause
  await attendre(110);
  assert.equal(partie.pause, true);
  await c.arreter('s');
});

test('décompte : deux acceptations ne relancent rien', async () => {
  const { c, journal } = banc();
  const cible = Date.now() + 5000;
  c.programmer('s', cible);
  c.programmer('s', cible);
  assert.deepEqual(journal, ['etat']);
  await c.arreter('s');
});
