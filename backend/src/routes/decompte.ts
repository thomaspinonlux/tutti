/**
 * /api/decompte — feat/decompte-nouvel-an
 *   GET  /:sessionId  (public) : état du décompte, lu par la TV et les téléphones.
 *   POST /:sessionId  (console): programmer, répéter, garder la pause, arrêter.
 * La télécommande passe par POST /api/sessions/:id/master/decompte.
 */
import { Router, type Request, type Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspace } from '../middleware/tenant.js';
import { prisma } from '../lib/prisma.js';
import { commanderDecompte, decompte } from '../lib/decompteMinuitPartie.js';

export const decompteRouter: Router = Router();

decompteRouter.get('/:sessionId', (req: Request<{ sessionId: string }>, res: Response): void => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.json({ etat: decompte.lire(req.params.sessionId) });
});

decompteRouter.post(
  '/:sessionId',
  requireAuth,
  requireWorkspace,
  async (req: Request<{ sessionId: string }>, res: Response): Promise<void> => {
    try {
      const session = await prisma.session.findFirst({
        where: { id: req.params.sessionId, establishment: { workspace_id: req.workspaceId! } },
        select: { id: true },
      });
      if (!session) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Partie introuvable' } });
        return;
      }
      const r = await commanderDecompte(session.id, req.body);
      if (!r) {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Action inconnue' } });
        return;
      }
      res.json(r);
    } catch (err: unknown) {
      console.error('[POST /api/decompte] error:', err);
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Erreur décompte' } });
    }
  },
);
