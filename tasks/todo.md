# Étape 1 : capture de données structurées (CAPTURE_DONNEES_V1)

Objectif : que chaque visite, chaque fin de mandat et chaque changement de prix produisent une
donnée exploitable par la future couche de features (section 28 de l'analyse DOMIORA), sans
alourdir la saisie (moins de 30 secondes par geste).

Constat sur l'existant :

- `comptes_rendus_visite.interet` existe déjà (4 valeurs) : réutilisé tel quel, pas de nouvelle
  échelle.
- `comptes_rendus_visite.prochaine_etape` est un texte libre : inexploitable statistiquement.
- `mandats.motif_resiliation` est un texte libre ; les fins « expiré » et « vendu » sont déjà
  dérivables (`date_fin`, compromis réalisé) et ne doivent pas être stockées une seconde fois.
- `biens.prix` est modifié en place par `modifierBien` : aucun historique des prix.
- `evenements_metier` est le journal du moteur d'automatisations (CHECK « une seule cible »,
  index d'idempotence) : on ne le détourne pas pour de l'analytique.

## Plan (migrations additives uniquement)

- [x] A. Compte rendu structuré
  - [x] `objections text[] NOT NULL DEFAULT '{}'`, CHECK sous-ensemble de : prix, travaux,
        luminosite, emplacement, surface, agencement, bruit, autre
  - [x] `suite text NULL`, CHECK : seconde_visite, offre, a_relancer, sans_suite
  - [x] Formulaire : cases à cocher pour les objections, boutons radio pour la suite
  - [x] Validation dans `enregistrerCompteRenduVisiteAction`, écriture dans le repository, type
  - [x] Affichage sur la fiche visite
- [x] B. Motif de fin de mandat structuré
  - [x] `motif_fin text NULL`, CHECK : retire_par_vendeur, vendu_par_concurrent,
        vendu_par_vendeur, projet_abandonne, autre
  - [x] Liste déroulante obligatoire au geste de résiliation ; `motif_resiliation` reste le
        complément libre
- [x] C. Acquéreur qui doit vendre
  - [x] `bien_a_vendre text NULL` sur `acquereurs`, CHECK : oui, non, ne_sait_pas
  - [x] Champ dans les formulaires de création et d'édition de l'acquéreur
- [x] D. Historique des prix
  - [x] Table `historique_prix_bien` en ajout seul (workspace_id, bien_id, ancien_prix,
        nouveau_prix, modifie_le)
  - [x] Écriture dans la même transaction que `modifierBien`, uniquement si le prix change
- [x] E. Contrôle qualité hebdomadaire
  - [x] Requête SQL versionnée : part des visites réalisées avec compte rendu structuré, part des
        mandats résiliés avec motif, nombre de changements de prix
- [x] F. Migration 0063 générée par drizzle-kit, relue à la main
- [x] G. Tests Vitest sur chaque validation et chaque écriture ; suite complète au vert
- [x] H. ADR-071 et mise à jour de `docs/DATA_MODEL.md`

## Hors périmètre

Vues de features, règles, journal des recommandations (étapes 2 à 4), toute modification de
l'UI au-delà des champs ci-dessus.

## Revue (2026-12-04)

Tout est livré sur la branche `feature/capture-donnees-v1`, migration `0063` purement additive.

Écarts par rapport au plan, tous volontaires :

- `bien_a_vendre` est un booléen nullable (NULL = inconnu) plutôt qu'un texte à trois valeurs :
  même convention que `necessite_parking`, mêmes helpers de formulaire (`parseTriEtat`).
- La cause de résiliation s'appelle `cause_resiliation` (à côté de `motif_resiliation`, inchangé).
- `historique_prix_bien` ne porte pas de `workspace_id` : c'est une feuille de `biens` (ADR-054),
  le test structurel d'appartenance l'impose.
- `objections` est facultatif dans le type TypeScript `CompteRenduVisite` (absent = aucune) pour ne
  pas imposer le champ aux constructions existantes ; la base garantit un tableau.

Vérification :

- `tsc --noEmit` sans erreur.
- Suite complète : 375 fichiers, 3 865 tests au vert (3 854 avant, 11 nouveaux).
- Tests modifiés : `mandat.test.ts` (les résiliations fournissent une cause, un test du refus
  ajouté), `mandatLifecycle.structurel.test.ts` (accepte `tx`), `appartenanceWorkspace.structurel.test.ts`
  (nouvelle feuille classée).
- Requête de contrôle qualité validée sur données temporaires (transaction annulée) : 2 visites,
  1 compte rendu structuré, 50 %, 1 changement de prix.

Non vérifié : rendu visuel des formulaires (aucun navigateur lancé), `next build`.
