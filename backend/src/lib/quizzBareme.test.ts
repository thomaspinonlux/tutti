/**
 * feat/quiz-bareme — le barème d'une question (quiz d'entreprise).
 * Cas tirés du quiz « AB End of Year Quiz 2026 » (10/12/2026).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contientApprox, lireBareme, pointsDuBareme, pointsPossibles } from './quizzBareme.js';
import { computeQuestionScore } from './quizzScoring.js';

const points = (bareme: unknown, soumis: string): number =>
  pointsDuBareme(lireBareme(bareme)!, soumis);

test('proche : la réponse attendue au milieu d une phrase, à une faute de frappe près', () => {
  const b = {
    bonus_vitesse: false,
    paliers: [{ points: 2, mode: 'proche', reponses: ['Schengen'] }],
  };
  for (const t of [
    'Schengen',
    'The Schengen Agreement',
    'shengen',
    'accord de schengen',
    'SCHENGEN!!',
  ]) {
    assert.equal(points(b, t), 2, t);
  }
  for (const t of ['Maastricht', 'Schumann', '', '   ']) assert.equal(points(b, t), 0, t);
});

test('proche : un nombre doit être exact', () => {
  const b = { paliers: [{ points: 2, mode: 'proche', reponses: ['2002'] }] };
  for (const t of ['2002', 'in 2002', '2002.']) assert.equal(points(b, t), 2, t);
  for (const t of ['2001', '2003', '12002']) assert.equal(points(b, t), 0, t);
});

test('paliers : le plus payé qui convient gagne, quel que soit l ordre d écriture', () => {
  const b = {
    paliers: [
      { points: 5, mode: 'proche', reponses: ['We want to remain what we are'] },
      { points: 10, mode: 'exact', reponses: ['Mir wëlle bleiwe wat mir sinn'] },
    ],
  };
  assert.equal(points(b, 'Mir wëlle bleiwe wat mir sinn'), 10);
  assert.equal(points(b, 'mir welle bleiwe wat mir sinn.'), 10);
  assert.equal(points(b, 'Mir wëlle bleiwe wat mir sinn - we want to remain what we are'), 10);
  assert.equal(points(b, 'Mir wëlle bleiwen wat mir sinn'), 0, 'exact : aucune faute admise');
  assert.equal(points(b, 'we want to remain what we are!'), 5);
  assert.equal(points(b, 'We are what we are'), 0);
});

test('contient : chaque groupe de fragments doit être présent', () => {
  const b = {
    paliers: [
      { points: 10, mode: 'contient', mots: [['luxemb'], ['67']] },
      { points: 2, mode: 'contient', mots: [['luxemb']] },
    ],
  };
  assert.equal(points(b, 'Luxembourg'), 2);
  assert.equal(points(b, 'Luxembourg, 67L'), 10);
  assert.equal(points(b, 'France 67'), 0);
});

test('tout / animateur : la réponse la plus drôle', () => {
  const b = lireBareme({
    bonus_vitesse: false,
    reponses_visibles: true,
    paliers: [
      { points: 10, mode: 'animateur' },
      { points: 3, mode: 'tout' },
    ],
  })!;
  assert.equal(pointsDuBareme(b, 'anything'), 3);
  assert.equal(pointsDuBareme(b, '  '), 0);
  assert.deepEqual(pointsPossibles(b, 10), [10, 3, 0]);
  assert.equal(b.reponses_visibles, true);
});

test('valeurs que l animateur peut donner', () => {
  assert.deepEqual(pointsPossibles(null, 100), [100, 0]);
  assert.deepEqual(pointsPossibles(lireBareme({ bonus_vitesse: false }), 2), [2, 0]);
});

test('barème illisible : ignoré', () => {
  assert.equal(lireBareme('x'), null);
  assert.equal(lireBareme([1]), null);
  assert.equal(
    lireBareme({ paliers: [{ points: -1, mode: 'tout' }, { points: 2, mode: 'zzz' }, null] })!
      .paliers.length,
    0,
  );
  assert.equal(lireBareme({})!.bonus_vitesse, true);
});

test('contientApprox', () => {
  assert.equal(contientApprox('Grand Duke Guilaume', 'Guillaume'), true);
  assert.equal(contientApprox('Grand Duke Henri', 'Guillaume'), false);
  assert.equal(contientApprox('lion', 'Red Lion'), false);
});

test('sans bonus de vitesse : les points exacts ; avec : comme avant', () => {
  const base = {
    is_correct: true,
    base_points: 2,
    submitted_at_ms: 0,
    started_at_ms: 0,
    time_limit_ms: 20_000,
  };
  assert.equal(computeQuestionScore({ ...base, sans_bonus: true }).score, 2);
  assert.equal(computeQuestionScore({ ...base, base_points: 100 }).score, 150);
});
