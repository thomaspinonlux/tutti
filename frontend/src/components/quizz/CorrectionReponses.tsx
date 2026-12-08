/**
 * <CorrectionReponses /> — feat/quiz-bareme
 *
 * Thomas, 08/12 : « l'animateur a un accès pour pouvoir faire les modifs s'il a
 * besoin ». Une fois la question révélée, TOUTES les réponses sont listées
 * (la console n'en montrait que dix) et l'animateur donne à chacune une des
 * valeurs du barème : valider une réponse libre refusée à tort, en refuser
 * une, choisir la réponse la plus drôle.
 *
 * Sert sur la console et sur le téléphone de l'animateur.
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface ReponseACorriger {
  participant_id: string;
  pseudo: string;
  team_id?: string | null;
  is_correct: boolean;
  score: number;
  submitted: string;
  corrige?: boolean;
  equipe_deja_marque?: boolean;
}

interface Props {
  reponses: ReponseACorriger[];
  /** Valeurs possibles, de la plus haute à 0. */
  pointsPossibles: number[];
  /** Nom d'une équipe par son id (parties en équipes). */
  nomEquipe?: (teamId: string) => string | undefined;
  /** null : lecture seule (écran public). */
  onCorriger: ((participantId: string, points: number) => Promise<void>) | null;
}

export function CorrectionReponses({
  reponses,
  pointsPossibles,
  nomEquipe,
  onCorriger,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const [enCours, setEnCours] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  const corriger = async (participantId: string, points: number): Promise<void> => {
    if (!onCorriger || enCours) return;
    setEnCours(participantId);
    setErreur(null);
    try {
      await onCorriger(participantId, points);
    } catch {
      setErreur(t('hostQuizz.correctionEchec'));
    } finally {
      setEnCours(null);
    }
  };

  return (
    <div>
      <p className="font-mono text-xs uppercase tracking-wider text-ink-soft mb-1">
        {t('hostQuizz.reponsesTitre', { count: reponses.length })}
      </p>
      {onCorriger && <p className="text-xs text-ink-soft mb-2">{t('hostQuizz.correctionAide')}</p>}
      {erreur && (
        <p role="alert" className="mb-2 rounded border-2 border-raspberry px-3 py-1.5 text-sm">
          {erreur}
        </p>
      )}
      {reponses.length === 0 ? (
        <p className="text-sm text-ink-soft">{t('hostQuizz.aucuneReponse')}</p>
      ) : (
        <ol className="space-y-1.5">
          {reponses.map((r) => {
            const equipe = r.team_id && nomEquipe ? nomEquipe(r.team_id) : undefined;
            return (
              <li
                key={r.participant_id}
                data-testid="reponse-a-corriger"
                className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 border-2 rounded text-sm ${
                  r.score > 0 ? 'border-basil bg-basil/20' : 'border-hairline bg-cream'
                }`}
              >
                <div className="min-w-0 flex-1 basis-48">
                  <p className="font-medium [overflow-wrap:anywhere]">
                    {r.pseudo}
                    {equipe && <span className="font-normal text-ink-soft"> · {equipe}</span>}
                  </p>
                  <p className="font-mono text-sm [overflow-wrap:anywhere]">
                    {r.submitted ? r.submitted : '—'}
                  </p>
                  {(r.corrige || r.equipe_deja_marque) && (
                    <p className="text-xs text-ink-soft">
                      {r.corrige
                        ? t('hostQuizz.corrigeParAnimateur')
                        : t('hostQuizz.equipeDejaMarque')}
                    </p>
                  )}
                </div>
                {onCorriger ? (
                  <div
                    className="flex flex-wrap items-center gap-1.5"
                    role="group"
                    aria-label={t('hostQuizz.pointsDe', { pseudo: r.pseudo })}
                  >
                    {pointsPossibles.map((p) => {
                      const actif = r.score === p;
                      return (
                        <button
                          key={p}
                          type="button"
                          disabled={enCours !== null}
                          aria-pressed={actif}
                          onClick={() => {
                            if (!actif) void corriger(r.participant_id, p);
                          }}
                          className={`min-h-[44px] min-w-[52px] rounded-lg border-2 px-3 font-mono font-bold tabular-nums transition disabled:opacity-50 ${
                            actif
                              ? p > 0
                                ? 'border-basil bg-basil text-[#0E0D17]'
                                : 'border-raspberry bg-raspberry text-white'
                              : 'border-hairline bg-transparent'
                          }`}
                        >
                          {p > 0 ? `+${p}` : '0'}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="font-mono font-bold tabular-nums">
                    {r.score > 0 ? `+${r.score}` : '0'}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/**
 * Ce que le joueur a répondu, lisible : pour un choix multiple le téléphone
 * envoie le numéro du choix, on montre le texte du choix.
 */
export function libelleReponse(type: string, choix: string[], soumis: string): string {
  if (type === 'MCQ' && /^\d+$/.test(soumis.trim())) {
    return choix[Number.parseInt(soumis, 10)] ?? soumis;
  }
  return soumis;
}

/** Les jeux dont l'animateur peut corriger les réponses. */
export function estCorrigeable(type: string): boolean {
  return type === 'MCQ' || type === 'TRUE_FALSE' || type === 'FREE_TEXT' || type === 'ESTIMATION';
}
