-- feat/quiz-bareme — barème propre à une question (quiz d'entreprise) :
-- paliers de points, pas de bonus de vitesse, réponses affichées à la salle.
-- Colonne nullable : toutes les questions existantes gardent la notation d'avant.
ALTER TABLE "questions" ADD COLUMN "bareme" JSONB;
