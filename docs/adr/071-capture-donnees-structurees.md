# ADR-071 — Capture de données structurées pour la future couche de features

Statut : accepté
Date : 2026-12-04
Chantier : `CAPTURE_DONNEES_V1`
Complète : ADR-011 (comptes rendus append-only), ADR-040 et ADR-063 (cycle de vie de la Visite),
ADR-060 (cycle de vie du mandat), ADR-054 (appartenance workspace)

## Contexte

DOMIORA veut, à terme, recommander chaque matin les actions à mener (risque de perte d'un mandat,
signal de prix, acquéreur à rappeler) à partir de règles explicables, puis de modèles. Ces règles
ont besoin de faits comptables. Or plusieurs faits clés n'existent qu'en texte libre ou pas du
tout :

- le compte rendu de visite porte un intérêt structuré, mais les objections et la suite donnée par
  l'acquéreur vivent dans `retour` et `prochaine_etape`, inexploitables statistiquement ;
- la résiliation d'un mandat n'a qu'un motif libre ;
- le prix d'un bien est modifié en place : aucune trace des baisses de prix ;
- rien n'indique qu'un acquéreur doit vendre pour acheter, alors que c'est un futur vendeur.

Une donnée non captée aujourd'hui est perdue définitivement : la capture précède toute analyse.

## Décision

Migration `0063`, purement additive :

1. **`comptes_rendus_visite.objections`** (text[], défaut vide, liste fermée par `CHECK`) et
   **`comptes_rendus_visite.suite`** (text, NULL, liste fermée). L'intérêt existant (4 valeurs) est
   réutilisé tel quel. Saisie facultative par cases à cocher et boutons radio, partagée par les deux
   formulaires (`ChampsCompteRenduStructure`). Une valeur hors liste est écartée sans refuser le
   compte rendu : le retour libre reste l'essentiel.
2. **`mandats.cause_resiliation`** (text, NULL, liste fermée, uniquement si `resilie_le` est posé).
   Exigée par le geste humain de résiliation ; `motif_resiliation` reste le complément libre. Les
   fins « expiré » et « vendu par le conseiller » ne sont pas saisies : elles se dérivent déjà du
   terme et du compromis réalisé.
3. **`acquereurs.bien_a_vendre`** (boolean, NULL = inconnu). Fait du dossier, jamais un critère de
   compatibilité.
4. **`historique_prix_bien`**, table en ajout seul, feuille de `biens`. Une ligne par changement
   effectif de prix, écrite dans la même transaction que `modifierBien` après lecture du prix
   précédent sous verrou (`SELECT … FOR UPDATE`).
5. **`ops/data/controle-qualite-capture.sql`** : contrôle hebdomadaire en lecture seule (part des
   visites réalisées avec un compte rendu structuré, résiliations avec cause, changements de prix).

`evenements_metier` n'est pas utilisée pour cette capture : c'est le journal du moteur
d'automatisations (une seule cible par ligne, index d'idempotence). L'analytique se lira sur les
tables métier elles-mêmes.

## Hors périmètre, volontairement

- Aucun backfill : les comptes rendus, résiliations et prix antérieurs restent sans donnée
  structurée, jamais déduite du texte libre.
- Aucune vue de features, aucune règle de recommandation, aucun journal des recommandations : étapes
  suivantes.
- Aucune lecture de ces champs par un moteur existant (compatibilité, automatisations, historique).

## Conséquences

- Les nouvelles saisies sont comptables immédiatement ; la requête de contrôle qualité dit si la
  saisie est réellement faite. Un taux de compte rendu structuré durablement sous 50 % est un signal
  produit (saisie jugée trop lourde), pas un problème de données.
- `modifierBien` ouvre désormais sa propre transaction (point de sauvegarde quand l'appelant en a
  déjà une).
- Les tests de résiliation fournissent une cause ; un refus de saisie est rapporté quand elle manque.

## Scalabilité

Aucun impact particulier : quatre colonnes et une table étroite, indexée par `(bien_id,
modifie_le)`. Le volume d'`historique_prix_bien` est borné par le nombre de baisses de prix, de
l'ordre de quelques lignes par bien.

## Réversibilité

Aucune dépendance fournisseur nouvelle : colonnes et table PostgreSQL standard, migration SQL
versionnée.
