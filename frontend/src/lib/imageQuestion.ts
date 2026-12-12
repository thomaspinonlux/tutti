/**
 * feat/quiz-photo — l'image d'une question de quiz (« à qui est cette photo ? »).
 *
 * Rend l'adresse de l'image quand la question en porte une (media_type IMAGE
 * + media_url en https), sinon null. Sert à la TV, à la console et au téléphone.
 */
import type { CurrentQuestionState } from '@tutti/shared';

export function imageDeLaQuestion(
  q: Pick<CurrentQuestionState, 'media_type' | 'media_url'> | null | undefined,
): string | null {
  if (!q || q.media_type !== 'IMAGE' || !q.media_url) return null;
  return q.media_url.startsWith('https://') ? q.media_url : null;
}
