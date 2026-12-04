-- CAPTURE_DONNEES_V1 (ADR-071) — contrôle qualité hebdomadaire de la capture structurée.
--
-- Lecture seule. À lancer sur une instance (une base par conseiller, ADR-070) :
--   psql "$DATABASE_URL" -f ops/data/controle-qualite-capture.sql
--
-- Une ligne par semaine ISO sur les 8 dernières semaines. Ce qu'on surveille :
--   - part des visites réalisées qui ont un compte rendu, puis un compte rendu STRUCTURÉ
--     (au moins une objection ou une suite renseignée) : c'est le taux qui conditionne toute
--     la couche de features ;
--   - part des résiliations de mandat qui portent une cause structurée ;
--   - nombre de changements de prix enregistrés.
-- Un taux de compte rendu structuré qui reste sous 50 % signale une saisie jugée trop lourde :
-- c'est un problème de produit, pas de donnée.

WITH semaines AS (
  SELECT generate_series(
           date_trunc('week', now()) - interval '7 weeks',
           date_trunc('week', now()),
           interval '1 week'
         ) AS debut
),
visites_realisees AS (
  SELECT date_trunc('week', v.realisee_le) AS semaine,
         count(*) AS nb_visites_realisees,
         count(cr.id) AS nb_avec_compte_rendu,
         count(cr.id) FILTER (WHERE cardinality(cr.objections) > 0 OR cr.suite IS NOT NULL) AS nb_avec_compte_rendu_structure
  FROM visites v
  LEFT JOIN comptes_rendus_visite cr ON cr.visite_id = v.id
  WHERE v.statut = 'realisee' AND v.realisee_le IS NOT NULL
  GROUP BY 1
),
resiliations AS (
  SELECT date_trunc('week', m.resilie_le::timestamptz) AS semaine,
         count(*) AS nb_resiliations,
         count(m.cause_resiliation) AS nb_avec_cause
  FROM mandats m
  WHERE m.resilie_le IS NOT NULL
  GROUP BY 1
),
prix AS (
  SELECT date_trunc('week', h.modifie_le) AS semaine,
         count(*) AS nb_changements_prix
  FROM historique_prix_bien h
  GROUP BY 1
)
SELECT to_char(s.debut, 'IYYY-"S"IW') AS semaine,
       coalesce(v.nb_visites_realisees, 0) AS visites_realisees,
       coalesce(v.nb_avec_compte_rendu, 0) AS avec_compte_rendu,
       coalesce(v.nb_avec_compte_rendu_structure, 0) AS avec_compte_rendu_structure,
       round(100.0 * v.nb_avec_compte_rendu_structure / nullif(v.nb_visites_realisees, 0)) AS pct_structure,
       coalesce(r.nb_resiliations, 0) AS resiliations,
       coalesce(r.nb_avec_cause, 0) AS resiliations_avec_cause,
       coalesce(p.nb_changements_prix, 0) AS changements_prix
FROM semaines s
LEFT JOIN visites_realisees v ON v.semaine = s.debut
LEFT JOIN resiliations r ON r.semaine = s.debut
LEFT JOIN prix p ON p.semaine = s.debut
ORDER BY s.debut DESC;
