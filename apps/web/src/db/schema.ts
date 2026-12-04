import { pgTable, text, real, integer, bigint, boolean, date, timestamp, uuid, unique, uniqueIndex, index, check, primaryKey, jsonb, type AnyPgColumn } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { ChoixFusionParChamp, IdentiteContactSnapshot, IdsDeplacesFusionContact } from "../types/contactFusion";
import type { SnapshotBonVisite } from "../types/bonVisite";

// ADR-054 — périmètre PROPRIÉTAIRE des données métier (OWNERSHIP). Une ligne métier appartient à
// exactement un workspace, pour toute sa vie ; aucun transfert d'un workspace à un autre n'existe.
//
// `id` en `text` avec `default("default")`, exactement le patron déjà éprouvé par
// `connexions_google` et `dossier_fiscal` : le produit reste mono-conseiller et la ligne unique
// 'default' rend cette unicité VISIBLE et intentionnelle plutôt qu'implicite. Ce n'est pas un
// identifiant de substitution — c'est la clé logique elle-même, comme
// `configurations_automatisation` (`regleCode` en PK directe).
//
// `nom` NULLABLE (ADR-009, `NULL` = information inconnue) : le workspace historique n'a jamais reçu
// de libellé, et la migration n'en invente aucun — jamais un "Workspace par défaut" fabriqué qui
// deviendrait ensuite une donnée que personne n'a saisie. Le nom AFFICHÉ du conseiller reste
// `ATLAS_ADVISOR_DISPLAY_NAME`, propriété d'INSTANCE (ADR-047), jamais confondue avec ce champ.
//
// Aucune colonne "au cas où" (pas de slug, pas de statut, pas d'organisation, pas de facturation) :
// ADR-054 écarte explicitement `organization`/`account` comme unité racine, et une future
// `organisations` qui contiendrait des workspaces serait une FK ajoutée ICI — jamais une reprise
// des tables métier.
// PRIVACY_GOVERNANCE_FOUNDATION_V1 (ADR-065) — identité JURIDIQUE du responsable du traitement
// métier, portée par le workspace.
//
// POURQUOI ICI, et pas ailleurs : ADR-054 a tranché que `workspace_id` est l'axe d'appartenance de
// toutes les données métier. Le responsable du traitement de ces données est donc celui qui tient
// le workspace — un conseiller en EI, une agence, une autre structure. Ces colonnes ne créent aucun
// concept nouveau : elles nomment enfin une entité dont le périmètre existait déjà.
//
// `nom` ci-dessus reste un LIBELLÉ D'AFFICHAGE libre, et ne devient jamais une raison sociale :
// confondre les deux ferait d'un intitulé de confort une affirmation juridique.
//
// TOUTES NULLABLES, sans exception et sans défaut. Un workspace existant n'a aucune de ces
// informations, et aucune ne peut être devinée : ni depuis `nom`, ni depuis
// `ATLAS_ADVISOR_DISPLAY_NAME` (propriété d'instance, nom d'affichage), ni depuis le nom du produit
// — `branding.ts` dit lui-même qu'il est « encore en cours de sécurisation juridique ». Un NOT NULL
// exigerait un backfill, donc une identité inventée. Aucun backfill n'est fait (migration 0059).
//
// PERSONNE PHYSIQUE OU MORALE, indifféremment : `controller_legal_name` reçoit « Prénom Nom » pour
// une entreprise individuelle comme une raison sociale pour une société. `controller_legal_form`
// reste du TEXTE LIBRE et non un enum : le catalogue réel des formes juridiques est long, évolutif,
// et un vocabulaire fermé prématuré refuserait des cas légitimes.
//
// CE QUI N'Y FIGURE PAS, volontairement (ADR-065 §non-objectifs) : carte professionnelle et son
// autorité de délivrance, réseau ou enseigne de rattachement, garantie financière, RCP. Ces
// informations ne servent pas à identifier un responsable de traitement ; elles relèvent d'une
// future identité d'agence / mentions légales, et les ajouter ici gonflerait ce modèle d'éléments
// qu'aucune notice de confidentialité n'exige.
export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey().default("default"),
    nom: text("nom"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    controllerLegalName: text("controller_legal_name"),
    controllerLegalForm: text("controller_legal_form"),
    controllerTradeName: text("controller_trade_name"),
    controllerAddressLine1: text("controller_address_line1"),
    controllerAddressLine2: text("controller_address_line2"),
    controllerPostalCode: text("controller_postal_code"),
    controllerCity: text("controller_city"),
    controllerCountryCode: text("controller_country_code"),
    controllerSiren: text("controller_siren"),
    privacyRightsEmail: text("privacy_rights_email"),
    dpoName: text("dpo_name"),
    dpoEmail: text("dpo_email"),
    privacyIdentityModifieLe: timestamp("privacy_identity_modifie_le", { withTimezone: true }),
  },
  (table) => [
    // FORME, jamais EXISTENCE : ces CHECK refusent une valeur malformée, et laissent passer
    // l'absence. C'est la seule garde que la base peut honnêtement porter — « cette identité est-elle
    // suffisante pour publier une notice ? » est une question de domaine, pas de colonne, et elle
    // vit dans `identiteResponsable.ts`.
    //
    // Les deux CHECK existants du dépôt portant sur une forme (`workspace_membres_role_check`,
    // `rfr_foyer_montant_positif_check`) suivent le même principe.
    check(
      "workspaces_controller_siren_check",
      sql`${table.controllerSiren} IS NULL OR ${table.controllerSiren} ~ '^[0-9]{9}$'`
    ),
    // ISO 3166-1 alpha-2 : exactement deux lettres majuscules. Aucun catalogue de pays n'est
    // embarqué — le vérifier en base exigerait de le maintenir en base.
    check(
      "workspaces_controller_country_code_check",
      sql`${table.controllerCountryCode} IS NULL OR ${table.controllerCountryCode} ~ '^[A-Z]{2}$'`
    ),
    // Les emails ne reçoivent AUCUN CHECK : le dépôt n'a aujourd'hui aucun pattern SQL d'email
    // (`contacts.email`, `workspace_membres.email`, `envois_email.destinataire_email` et
    // `transmissions_dossier_notaire.destinataire_email` en sont tous dépourvus), et en introduire un
    // ici créerait une seconde règle de forme pour la même donnée — exactement ce que
    // `contactFormulaire.ts` refuse pour la normalisation. La validation reste applicative.
  ]
);

// ADR-054 — ACCESS, jamais OWNERSHIP et jamais IDENTITY. Cette table dit "cette identité humaine a
// accès à ce workspace" ; elle ne dit ni qui possède une ligne métier (c'est `workspace_id`), ni qui
// a créé quoi (aucune colonne d'auteur n'existe encore, et aucun backfill d'auteur ne serait honnête
// sur l'historique).
//
// `identiteSub` est le `sub` Google déjà porté par la session Atlas (ADR-047,
// src/lib/auth/sessionAtlas.ts) — AUCUNE seconde notion d'utilisateur n'est créée : pas de table
// `utilisateurs`, pas de mot de passe, pas d'inscription. L'allowlist à une seule adresse
// (`ATLAS_ALLOWED_EMAIL`, src/lib/auth/allowlist.ts) reste seule maîtresse de qui peut entrer ;
// cette table ne l'assouplit pas et n'est lue par aucun chemin d'authentification aujourd'hui.
//
// PK COMPOSITE (workspaceId, identiteSub), jamais un uuid de substitution : c'est la clé logique
// réelle, il n'existe pas de second axe d'identité pour une appartenance — même raisonnement
// explicitement retenu pour `compatibilites_bien_acquereur_etat`. Une contrainte UNIQUE séparée
// serait redondante avec cette PK.
//
// `role` : vocabulaire FERMÉ à 'owner' (ADR-054 §5). 'member'/'manager'/'admin' sont réservés dans
// la réflexion mais volontairement ABSENTS du CHECK — une valeur acceptée sans sémantique
// implémentée serait un état à moitié construit (même refus que `biens.chargeHonoraires`, où
// 'partagee' n'existe pas tant que la répartition n'est pas modélisée). Ajouter une valeur exigera
// d'implémenter son comportement dans le même lot.
//
// AUCUNE ligne n'est insérée par la migration : le `sub` Google n'est jamais persisté (ADR-047 —
// "Aucun id_token/access_token n'est jamais persisté"), il n'est connu qu'au retour du callback
// OIDC. Une appartenance initiale ne peut donc PAS être établie de façon déterministe hors ligne ;
// l'inventer (un `sub` fabriqué, ou l'email en guise de `sub`) créerait une identité qui n'existe
// pas. Elle sera posée par le lot qui résout le workspace en session.
export const workspaceMembres = pgTable(
  "workspace_membres",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    identiteSub: text("identite_sub").notNull(),
    email: text("email").notNull(),
    role: text("role").notNull(),
    ajouteLe: timestamp("ajoute_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.identiteSub] }),
    check("workspace_membres_role_check", sql`${table.role} IN ('owner')`),
  ]
);

// ADR-054 §6 — SECRET PERSONNEL, jamais un actif du workspace : cette table porte un refresh token
// OAuth accordé par UNE identité humaine. Elle ne reçoit donc AUCUN `workspace_id`, et n'en recevra
// jamais. Aucun partage implicite d'un token entre membres — une boîte mail ou un agenda
// d'organisation serait une connexion distincte, accordée explicitement à ce titre, jamais
// l'élargissement silencieux du token personnel d'un conseiller.
//
// WORKSPACE_SCOPING_V2D2 — la promesse d'ADR-054 §6 (« le jour du multi-utilisateur elle gagnera
// une référence vers l'identité ») est tenue ici : la PK devient `identite_sub`, une ligne PAR
// personne. Jusqu'à ce lot, l'identité de la ligne était le littéral `'default'` : le second membre
// qui connectait Google ÉCRASAIT le token du premier (upsert sur cet id), et tout appel
// Calendar/Gmail de n'importe quelle session tapait sur le compte du dernier connecté.
//
// `identite_sub` est le `sub` OIDC de la session Atlas (`DonneesSessionAtlas`, ADR-047) — stable,
// non modifiable, déjà la clé d'appartenance (`workspace_membres.identite_sub`). JAMAIS l'email
// (mutable côté fournisseur), jamais le workspace (§6 ci-dessus).
//
// AUCUNE FK : il n'existe pas de table d'utilisateurs, et `workspace_membres.identite_sub` n'est
// pas unique (PK composite avec le workspace). Inventer une FK vers elle rattacherait un secret
// personnel à une APPARTENANCE — exactement ce que §6 refuse. Le périmètre est donc porté par la
// colonne seule, comme pour toute racine de ce schéma.
export const connexionsGoogle = pgTable("connexions_google", {
  identiteSub: text("identite_sub").primaryKey(),
  refreshTokenChiffre: text("refresh_token_chiffre").notNull(),
  scope: text("scope").notNull(),
  creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
});

// Mémoire contextuelle d'Atlas : la correspondance métier (bien/client/type) qu'Atlas retient
// pour un élément externe donné, quelle que soit son origine (Google Calendar aujourd'hui ;
// Gmail, SMS, WhatsApp, documents demain). Ajouter un connecteur ne crée jamais de nouvelle
// table : seulement de nouvelles lignes avec un `source`/`typeElement` différents.
// bienId/clientId restent des références texte vers le catalogue mocké (data/biens.ts,
// data/clients.ts) — pas de FK : ces catalogues ne vivent pas encore en base (hors périmètre).
//
// WORKSPACE_SCOPING_V2D1 (ADR-054, question ouverte n°4) — appartenance TRANCHÉE : WORKSPACE.
//
// Le doute était réel : la table mémorise des décisions humaines portant sur des éléments issus
// d'un Google Calendar PERSONNEL (`connexions_google`, secret d'identité, ADR-054 §6), ce qui la
// tirait vers l'identité. Ce qui tranche, c'est ce qu'elle CONTIENT : `bien_id`/`client_id` sont
// des données de dossier, et c'est exactement ce contenu qui fuyait d'un périmètre à l'autre. Une
// appartenance par identité aurait de plus créé un silo entre membres d'un même workspace — une
// correction faite par l'un n'aurait pas profité à l'autre, alors que c'est le même dossier.
//
// L'unicité porte donc sur le TRIPLET (migration 0055) : deux workspaces peuvent légitimement
// mémoriser le même élément externe avec des conclusions différentes, puisqu'ils ne matchent plus
// contre le même référentiel. `UNIQUE(source, identifiant_externe)` rendait cela impossible et
// faisait écraser la décision d'un workspace par celle d'un autre.
//
// `bien_id`/`client_id` restent du texte sans FK (ADR-010, catalogues mockés) : le périmètre est
// porté par la COLONNE de cette table, jamais dérivé de cibles qui ne sont pas des références.
export const memoireContextuelle = pgTable(
  "memoire_contextuelle",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP), tranchée par WORKSPACE_SCOPING_V2D1. Aucun DEFAULT : un
    // oubli doit échouer immédiatement, jamais être silencieusement rangé dans le workspace
    // historique (même principe que les racines posées par 0033).
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    source: text("source").notNull(),
    typeElement: text("type_element").notNull(),
    identifiantExterne: text("identifiant_externe").notNull(),
    bienId: text("bien_id"),
    clientId: text("client_id"),
    typeMetier: text("type_metier").notNull().default("autre"),
    confidenceBien: real("confidence_bien"),
    confidenceClient: real("confidence_client"),
    confidenceType: real("confidence_type"),
    overallConfidence: real("overall_confidence").notNull(),
    statutValidation: text("statut_validation").notNull().default("auto"),
    empreinteContenu: text("empreinte_contenu"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("memoire_contextuelle_workspace_source_identifiant_unique").on(
      table.workspaceId,
      table.source,
      table.identifiantExterne
    ),
    check(
      "memoire_contextuelle_type_metier_check",
      sql`${table.typeMetier} IN ('visite','estimation','appel','signature','prospection','autre')`
    ),
    check(
      "memoire_contextuelle_statut_validation_check",
      sql`${table.statutValidation} IN ('auto','confirme','corrige','ignore')`
    ),
  ]
);

// Premier bien réel persisté (hors mocks data/biens.ts). Les colonnes etage/ascenseur/parking/
// exterieur sont nullable sans défaut : NULL = information inconnue, jamais interprétée comme
// false ou "aucun" — c'est le repository qui traduit NULL -> undefined côté type métier.
export const biens = pgTable(
  "biens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). SANS DEFAULT depuis la migration 0033 : le filet posé par
    // 0032 a été retiré une fois tous les chemins d'écriture rendus explicites. C'est un invariant
    // de sécurité, pas un détail — une écriture qui oublierait l'appartenance échoue désormais
    // immédiatement au lieu d'être silencieusement rangée dans le workspace historique.
    // La valeur vient du contexte authentifié (`exigerWorkspaceCourant`) ou du contexte d'exécution
    // machine (`resoudreWorkspaceExecutionMachine`) — jamais d'un littéral dans un repository.
    // Pas de CASCADE : aucun workspace n'est jamais supprimé, NO ACTION (défaut Drizzle) suffit —
    // même choix déjà fait pour `evenements_metier.compromis_id` et
    // `compatibilites_bien_acquereur_etat`.
    // Aucun index dans ce lot : avec une seule valeur possible, un index sur cette colonne ne serait
    // jamais retenu par le planificateur et ne coûterait que des écritures. Les index composites
    // (`workspace_id`, …) viendront avec le filtrage réel, sur des requêtes mesurées.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    reference: text("reference").notNull(),
    titre: text("titre").notNull(),
    type: text("type").notNull(),
    adresse: text("adresse").notNull(),
    ville: text("ville").notNull(),
    codePostal: text("code_postal").notNull(),
    surface: real("surface").notNull(),
    pieces: integer("pieces").notNull(),
    prix: integer("prix").notNull(),
    statutMandat: text("statut_mandat").notNull().default("actif"),
    dateMandat: date("date_mandat").notNull(),
    caracteristiques: text("caracteristiques").array().notNull().default([]),
    description: text("description").notNull().default(""),
    etage: integer("etage"),
    ascenseur: boolean("ascenseur"),
    parking: boolean("parking"),
    exterieur: text("exterieur"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
    // NULL = actif, non-NULL = archivé à cet instant (ADR-012). Sorti des flux actifs (listes,
    // matching) sans suppression physique — jamais touché par une édition (modifierBien ne le
    // référence pas dans son SET).
    archiveLe: timestamp("archive_le", { withTimezone: true }),
    // Jalons du statut commercial du bien (ADR-014) : timestamps de jalons plutôt qu'un enum,
    // source de vérité unique, aucun champ statut dérivé stocké. NULL/NULL = en commercialisation.
    // compromisSigneLe peut être posé sans offreEnCoursLe (compromis marqué directement) — jamais
    // l'inverse ne doit être créé artificiellement par le code applicatif.
    offreEnCoursLe: timestamp("offre_en_cours_le", { withTimezone: true }),
    compromisSigneLe: timestamp("compromis_signe_le", { withTimezone: true }),
    // Déclaratif, texte libre (ADR-029) : pas d'entité copropriete en V1 (aucun besoin de
    // mutualisation entre plusieurs biens exprimé aujourd'hui). Sert de référence pour une
    // comparaison humaine avec documentsBien.coproprieteDeclaree (anti-mauvais-dossier futur,
    // jamais automatique dans cette passe). NULL = non renseigné, jamais "pas de copropriété".
    nomCopropriete: text("nom_copropriete"),
    // Condition commerciale du mandat (ADR-029) : qui supporte les honoraires d'agence de la
    // transaction. Portée par `biens` (pas `compromis`) car c'est une caractéristique du mandat/de
    // l'annonce, connue avant toute offre ou tout compromis — poser le champ ici permet à Atlas de
    // signaler l'absence d'information dès la commercialisation, pas seulement au moment du
    // compromis, et évite toute ressaisie/duplication entre bien et compromis. NULL = non
    // renseigné ("Charge des honoraires non renseignée"), jamais une valeur par défaut inventée.
    // V1 volontairement binaire : aucun modèle de répartition réelle (montants/pourcentages par
    // partie) n'est demandé aujourd'hui, "partagee" n'est donc pas dans le vocabulaire — l'ajouter
    // sans modéliser la répartition serait un état à moitié construit.
    // Distinct de remuneration.montantRemunerationConseillerCentimes (ADR-021, part du conseiller) :
    // deux faits jamais confondus, l'un qualitatif (qui paie les honoraires de la transaction),
    // l'autre financier (combien perçoit le conseiller).
    chargeHonoraires: text("charge_honoraires"),
    // Code commune INSEE canonique (ADR-035, citycode IGN) — chaîne, jamais un entier (Corse :
    // "2A"/"2B"). Résolu automatiquement (adresse/ville/codePostal -> IGN Géoplateforme) à chaque
    // création/modification du bien, jamais calculé à la lecture ni saisi manuellement. NULL si
    // l'IGN était indisponible ou le résultat insuffisamment fiable — jamais bloquant pour
    // l'enregistrement du bien, jamais une ancienne valeur périmée conservée après un changement
    // d'adresse (la résolution est toujours refaite en entier, jamais fusionnée avec l'existant).
    // Sert uniquement au critère géographique du moteur de compatibilité (src/lib/compatibilite/) —
    // ne remplace jamais adresse/ville/codePostal, qui restent la saisie de référence affichée.
    codeInseeCommune: text("code_insee_commune"),
  },
  (table) => [
    check("biens_type_check", sql`${table.type} IN ('appartement','maison','studio','loft','local_commercial')`),
    check("biens_statut_mandat_check", sql`${table.statutMandat} IN ('actif','suspendu','expire')`),
    check(
      "biens_exterieur_check",
      sql`${table.exterieur} IS NULL OR ${table.exterieur} IN ('aucun','balcon','terrasse','jardin')`
    ),
    check(
      "biens_charge_honoraires_check",
      sql`${table.chargeHonoraires} IS NULL OR ${table.chargeHonoraires} IN ('vendeur','acquereur')`
    ),
  ]
);

// ADR-055 §A — IDENTITÉ CANONIQUE d'une personne, indépendante de tout dossier. C'est la première
// brique du modèle canonique ; elle coexiste avec `prospects_vendeurs` et `acquereurs`, qui restent
// la source de vérité des workflows existants pendant toute la transition (ADR-055, Stratégie de
// migration, étape 1 : « Créer `contacts` seul, alimenté par les écrans existants, sans rien
// débrancher »).
//
// AUCUNE COLONNE DE RÔLE — ni `role`, ni `type`, ni `statut`, ni `pipeline`. Un contact est vendeur
// parce qu'il est partie d'un projet vendeur, acquéreur parce qu'il est partie d'un projet
// acquéreur : le rôle se DÉRIVE des relations, exactement comme le statut de tâche se dérive de
// `terminee_le`/`annulee_le` (ADR-028) et le statut commercial des jalons (ADR-014). Stocker le rôle
// ici créerait une seconde vérité, et rendrait le CAS 8 d'ADR-055 (une personne qui cumule les
// casquettes) inexprimable. Invariant verrouillé par contactCanonique.structurel.test.ts.
//
// AUCUN IDENTIFIANT FOURNISSEUR (ADR-056 §1/§8) : pas de `playiad_id`, `hektor_id`, `apimo_id`.
// L'identité canonique est l'`id` interne ; les correspondances externes vivront dans
// `references_externes` (N références → 1 entité), table non créée à ce jour.
//
// `nom` est le SEUL champ obligatoire. C'est le seul que les deux modèles historiques garantissent :
// `acquereurs` impose prenom/email/telephone NOT NULL, mais `prospects_vendeurs` les laisse tous
// nullables — un lead de prospection terrain peut n'être connu que par son nom (ADR-027 §1). Rendre
// l'email ou le téléphone obligatoire ici rendrait une partie du réel existant non représentable.
//
// AUCUNE CONTRAINTE D'UNICITÉ sur email ou téléphone, et c'est une décision, pas un oubli :
// un couple partage une adresse email, une famille partage un numéro, un prospect peut n'avoir ni
// l'un ni l'autre, et la même personne existe légitimement dans deux workspaces. Une contrainte
// UNIQUE serait un mensonge qui bloquerait des saisies vraies. La déduplication se fera par
// recherche de candidats et validation humaine (ADR-055 §H : jamais de fusion automatique).
//
// Champs volontairement ABSENTS pour l'instant, tous additifs le jour où un consommateur existe :
// `personne_morale` (cité par ADR-055 §A, mais aucun écran ne le saisit et aucune règle ne le lit),
// `archive_le` (aucun geste d'archivage de contact n'existe) et `modifie_le` (aucun chemin de
// modification). Les poser sans lecteur ni écrivain produirait des colonnes mortes — le schéma
// refuse cet état à moitié construit partout ailleurs.
export const contacts = pgTable("contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
  workspaceId: text("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  nom: text("nom").notNull(),
  prenom: text("prenom"),
  email: text("email"),
  telephone: text("telephone"),
  creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  // ADR-057 — posée AVEC le premier chemin d'écriture, jamais avant : ce commentaire disait
  // « absent tant qu'aucun chemin de modification n'écrit ici », et ce chemin existe désormais
  // (`modifierIdentiteContact`). Même patron que `acquereurs.modifie_le` et `biens.modifie_le` :
  // NOT NULL avec défaut, donc égale à `cree_le` pour une ligne jamais corrigée — aucune migration
  // n'invente de date, et « jamais modifié » se lit `modifie_le = cree_le`.
  modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
  // ADR-059 — MARQUEUR DE FUSION, jamais un DELETE (ADR-012, ADR-055 §H : « l'un devient alias de
  // l'autre »). NULL = contact ACTIF, l'état de toute ligne créée ; non NULL = contact ABSORBÉ,
  // figé : il pointe la personne sous laquelle son historique continue. Les deux colonnes vont
  // ensemble (CHECK) : un pointeur sans date, ou une date sans pointeur, serait un état que
  // personne n'a décidé. Auto-référence sans CASCADE, comme `mandats.remplace_mandat_id`.
  //
  // Posées AVEC le modèle de fusion (lecture d'un absorbé, exclusion des recherches actives), AVANT
  // le moteur qui les écrira : aucun chemin de production ne les renseigne encore.
  fusionneDansContactId: uuid("fusionne_dans_contact_id").references((): AnyPgColumn => contacts.id),
  fusionneLe: timestamp("fusionne_le", { withTimezone: true }),
},
  (table) => [
    // ADR-058 — le filtre le plus sélectif de toute recherche de personne, et le seul qui manquait :
    // `contacts` n'avait que sa PK. Posé AVEC le premier lecteur de production de cette table, pas
    // avant. Aucun index sur `email` ni `telephone` : la recherche a besoin de ressemblance, pas
    // d'égalité, et un index d'unicité sur ces colonnes serait le mensonge qu'ADR-055 §H écarte.
    index("contacts_workspace_idx").on(table.workspaceId),
    // ADR-059 — un contact est fusionné tout entier ou pas du tout.
    check(
      "contacts_fusion_coherente_check",
      sql`(${table.fusionneDansContactId} IS NULL) = (${table.fusionneLe} IS NULL)`
    ),
    // Un contact ne peut pas être absorbé par lui-même : la chaîne de fusion doit pouvoir se
    // résoudre (bornée côté lecture, mais le cas trivial est refusé par la base).
    check(
      "contacts_fusion_pas_soi_meme_check",
      sql`${table.fusionneDansContactId} IS NULL OR ${table.fusionneDansContactId} <> ${table.id}`
    ),
    // Partiel : seuls les absorbés y figurent — la résolution d'une chaîne et la lecture inverse
    // (« qui a été fusionné dans X ? ») n'ont rien à faire des actifs.
    index("contacts_fusionne_dans_idx")
      .on(table.fusionneDansContactId)
      .where(sql`${table.fusionneDansContactId} IS NOT NULL`),
  ]
);

// ADR-059 — JOURNAL DE FUSION : une ligne par fusion humaine, écrite une fois, jamais modifiée ni
// supprimée (verrouillé structurellement : aucun UPDATE ni DELETE de cette table dans src). C'est
// la trace qui permet de comprendre, et le jour venu de défaire à la main, ce qu'une fusion a
// déplacé : identités avant/après, choix humain champ par champ, ids déplacés par table,
// avertissements acquittés. `contacts.fusionne_dans_contact_id` dit OÙ ; cette table dit QUOI, QUI,
// QUAND et COMMENT.
//
// FEUILLE de `contacts` (ADR-054 §7) : ses deux FK sont NOT NULL, donc aucun `workspace_id`
// dupliqué — l'appartenance est celle des deux contacts, que le moteur futur vérifiera identique
// (fusion inter-workspace interdite). Pas de CASCADE : aucun contact n'est jamais supprimé.
//
// Les colonnes `jsonb` portent des STRUCTURES typées côté application (types/contactFusion.ts),
// jamais un payload libre : un journal qu'on ne sait plus relire ne trace rien.
//
// Aucun écrivain de production dans ce lot : le moteur transactionnel de fusion viendra à part.
export const contactFusions = pgTable(
  "contact_fusions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contactSurvivantId: uuid("contact_survivant_id")
      .notNull()
      .references(() => contacts.id),
    contactAbsorbeId: uuid("contact_absorbe_id")
      .notNull()
      .references(() => contacts.id),
    fusionneLe: timestamp("fusionne_le", { withTimezone: true }).notNull().defaultNow(),
    // Qui a décidé (ADR-054 : identité de session). Nullable : une restauration technique future
    // pourrait ne pas avoir de session humaine derrière elle — le journal ne doit pas mentir.
    fusionneParSub: text("fusionne_par_sub"),
    fusionneParEmail: text("fusionne_par_email"),
    identiteAvantSurvivant: jsonb("identite_avant_survivant").$type<IdentiteContactSnapshot>().notNull(),
    identiteAvantAbsorbe: jsonb("identite_avant_absorbe").$type<IdentiteContactSnapshot>().notNull(),
    identiteFinale: jsonb("identite_finale").$type<IdentiteContactSnapshot>().notNull(),
    choixParChamp: jsonb("choix_par_champ").$type<ChoixFusionParChamp>().notNull(),
    idsDeplaces: jsonb("ids_deplaces").$type<IdsDeplacesFusionContact>().notNull(),
    avertissementsAcquittes: jsonb("avertissements_acquittes").$type<string[]>().notNull(),
  },
  (table) => [
    check("contact_fusions_pas_soi_meme_check", sql`${table.contactSurvivantId} <> ${table.contactAbsorbeId}`),
    index("contact_fusions_survivant_idx").on(table.contactSurvivantId),
    index("contact_fusions_absorbe_idx").on(table.contactAbsorbeId),
  ]
);

// ADR-055 §B — PROJET ACQUÉREUR canonique : une intention immobilière située dans le temps, pas
// une personne. C'est la moitié « projet » de `acquereurs`, extraite pour que la même personne
// puisse porter plusieurs recherches successives (CAS 4) sans dupliquer son identité, et pour qu'un
// projet puisse être porté par deux personnes (CAS 3) sans dupliquer le projet.
//
// AUCUNE IDENTITÉ HUMAINE ICI — ni `nom`, ni `prenom`, ni `email`, ni `telephone`. L'identité est
// celle des Contacts qui participent au projet, atteints par `parties_projet`. La reproduire ici
// recréerait exactement la confusion personne/projet que ce modèle défait, et rendrait indécidable
// « à qui » appartient un projet à deux acquéreurs. Invariant verrouillé par
// projetAcquereurCanonique.structurel.test.ts.
//
// Les colonnes retenues sont EXACTEMENT celles que `evaluerCompatibilite(bien, acquereur,
// secteurs)` lit aujourd'hui, plus `stade_projet`. Ce n'est pas une recopie de `acquereurs` : c'est
// le sous-ensemble dont un consommateur réel est déjà identifié — le moteur de compatibilité, qui
// basculera sur ce modèle dans un lot ultérieur. Les champs laissés de côté le sont pour une
// raison : `notes` et `date_premiere_contact` décrivent la RELATION avec la personne autant que le
// projet, et les trancher sans consommateur inventerait une frontière (dette documentée dans
// DATA_MODEL.md). `modifie_le` est absent tant qu'aucun chemin de modification n'écrit ici.
//
// `stade_projet` reste STOCKÉ, avec le même vocabulaire fermé que `acquereurs` : c'est le modèle
// existant, et ADR-055 §B place explicitement le parcours commercial sur le projet, jamais sur le
// contact. Ne pas le dériver ici serait cohérent avec ADR-014 le jour où des jalons timestamp
// existeront ; ils n'existent pas côté acquéreur, et en inventer serait fabriquer des faits.
//
// `archive_le` suit ADR-012 (jamais de DELETE) et tient lieu de cycle de vie : un projet clos,
// abandonné ou suspendu est archivé. Aucune machine à états n'est introduite — le modèle actuel
// n'en a aucune, et en inventer une créerait un vocabulaire que personne n'écrit ni ne lit.
export const projetsAcquereur = pgTable(
  "projets_acquereur",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). RACINE, et non feuille de `contacts` : un projet porté
    // par deux personnes n'appartient à aucune des deux en particulier, son périmètre ne peut donc
    // pas être dérivé d'un contact. Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    budgetMin: integer("budget_min").notNull(),
    budgetMax: integer("budget_max").notNull(),
    criteres: text("criteres").array().notNull().default([]),
    stadeProjet: text("stade_projet").notNull().default("decouverte"),
    piecesMin: integer("pieces_min"),
    surfaceMin: real("surface_min"),
    accessibiliteRequise: boolean("accessibilite_requise"),
    necessiteParking: boolean("necessite_parking"),
    necessiteExterieur: boolean("necessite_exterieur"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    // Même principe que acquereurs.archiveLe (ADR-012).
    archiveLe: timestamp("archive_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "projets_acquereur_stade_projet_check",
      sql`${table.stadeProjet} IN ('decouverte','recherche_active','offre','compromis','acte')`
    ),
  ]
);

// ADR-055 §B — PROJET VENDEUR canonique : une intention de VENDRE située dans le temps. C'est la
// généralisation de `prospects_vendeurs`, dont ADR-027 §1 assume explicitement les limites — « un
// seul contact principal par opportunité », « une seule opportunité par bien potentiel », et une
// séparation contact <-> opportunité renvoyée à « une passe ultérieure ». C'est cette passe.
//
// AUCUNE IDENTITÉ HUMAINE ICI — ni `nom`, ni `prenom`, ni `email`, ni `telephone`. Les vendeurs
// sont des Contacts, atteints par `parties_projet`. Un couple qui vend en indivision porte UN
// projet à deux : y recopier « le » nom obligerait à en désigner un arbitrairement, exactement la
// limite d'ADR-027 que ce modèle lève.
//
// Ce que cette table porte : le PARCOURS de l'intention de vente. Les jalons `timestamptz` sont
// repris tels quels d'ADR-027 (ADR-055 §B les conserve explicitement), avec leur consommateur déjà
// écrit : `deriverStatutProspectVendeur()`, qui déduit le statut du jalon le plus avancé RÉELLEMENT
// atteint. Aucun `stade_projet` n'est créé — le modèle vendeur n'en a jamais eu, et en stocker un
// créerait la seconde vérité qu'ADR-014/ADR-027 refusent partout.
//
// Ce que cette table NE porte PAS, et pourquoi :
//   - `adresse_bien_potentiel`, `secteur_bien_potentiel`, `ville`, `code_postal`, `type_bien`,
//     `bien_id` : ils décrivent le BIEN, pas le projet. Les recopier ici figerait la frontière
//     projet/bien avant que le lot Property/Mandat ne la traite (voir DATA_MODEL.md).
//   - toute donnée de MANDAT (numéro, type, exclusivité, date de fin, résiliation) : ADR-055 §F en
//     fait une entité à part entière, non créée à ce jour. `mandat_propose_le` et `mandat_signe_le`
//     restent ici parce que ce sont des JALONS DU PROJET (« nous avons proposé », « un mandat a été
//     signé »), pas des attributs du mandat — le jour où `mandats` existera, `mandat_signe_le`
//     deviendra dérivable de `mandats.date_debut` et cette colonne pourra disparaître.
//
// `motif_perte`/`date_perte` (issue commerciale) restent distincts d'`archive_le` (geste
// administratif, ADR-012) — même distinction que `prospects_vendeurs`, jamais confondus.
export const projetsVendeur = pgTable(
  "projets_vendeur",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). RACINE pour la même raison que `projets_acquereur` : un
    // projet porté par deux vendeurs n'appartient à aucun des deux en particulier.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    origineLead: text("origine_lead"),
    origineLeadDetail: text("origine_lead_detail"),
    // Jalons ADR-027, repris tels quels. `rdv_estimation_prevu_le` (planifié) ne fait jamais
    // avancer le statut : seul `rdv_estimation_realise_le` (tenu) le fait.
    qualifieLe: timestamp("qualifie_le", { withTimezone: true }),
    rdvEstimationPrevuLe: timestamp("rdv_estimation_prevu_le", { withTimezone: true }),
    rdvEstimationRealiseLe: timestamp("rdv_estimation_realise_le", { withTimezone: true }),
    estimationProposeeCentimes: integer("estimation_proposee_centimes"),
    estimationProposeeLe: date("estimation_proposee_le"),
    mandatProposeLe: timestamp("mandat_propose_le", { withTimezone: true }),
    mandatSigneLe: timestamp("mandat_signe_le", { withTimezone: true }),
    motifPerte: text("motif_perte"),
    datePerte: date("date_perte"),
    // ADR-027 §4 : seules de VRAIES interactions le font avancer, jamais un jalon de pipeline ni
    // une note interne. La règle voyage avec la colonne.
    dernierContactLe: timestamp("dernier_contact_le", { withTimezone: true }),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    // Geste administratif (doublon, erreur de saisie), ADR-012 — jamais l'issue commerciale.
    archiveLe: timestamp("archive_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "projets_vendeur_estimation_positive_check",
      sql`${table.estimationProposeeCentimes} IS NULL OR ${table.estimationProposeeCentimes} > 0`
    ),
    check(
      "projets_vendeur_origine_lead_check",
      sql`${table.origineLead} IS NULL OR ${table.origineLead} IN ('recommandation','ancien_client','site_web','reseaux_sociaux','prospection_terrain','panneau','salon_evenement','apport_affaire','autre')`
    ),
    check(
      "projets_vendeur_motif_perte_check",
      sql`${table.motifPerte} IS NULL OR ${table.motifPerte} IN ('projet_abandonne','choix_agence_concurrente','desaccord_estimation','injoignable','bien_vendu_autrement','delai_calendrier','autre')`
    ),
  ]
);

// ADR-055 §F — MANDAT : le contrat confié au professionnel pour une période donnée. Entité à part
// entière, tranchée « OUI » par l'ADR, et non une poignée de colonnes dispersées sur `biens` et
// `prospects_vendeurs`.
//
// FEUILLE DE `biens` (ADR-055 §F l'écrit ainsi, et ADR-054 §7 en tire les conséquences) :
// `bien_id` NOT NULL, donc AUCUN `workspace_id` dupliqué — le périmètre est celui du bien.
// Ce n'est pas une feuille de `projets_vendeur` : un mandat porte sur un ACTIF identifié, et un
// mandat signé sur un bien reste un fait même quand aucun projet canonique ne le précède (toutes
// les opportunités antérieures au lot §B sont dans ce cas). Le projet reste rattachable, mais
// facultatif.
//
// UN BIEN, PLUSIEURS MANDATS SUCCESSIFS : aucune unicité sur `bien_id`. Un bien remandaté deux ans
// plus tard a deux mandats, et le premier n'est ni écrasé ni supprimé.
// UN PROJET, PLUSIEURS MANDATS : aucune unicité sur `projet_vendeur_id` non plus — sinon
// l'historique d'un projet qui a connu un mandat expiré puis un renouvellement serait inexprimable.
//
// AUCUN STATUT STOCKÉ (ADR-055 §F, invariant 9, et ADR-014 partout ailleurs) : « actif », « expiré »
// et « résilié » se DÉDUISENT de `date_debut`, `date_fin` et `resilie_le`. Le stocker créerait une
// seconde vérité qui dériverait dès le lendemain du jour où un mandat expire — précisément le genre
// de faux fait qu'aucun processus nocturne ne viendrait corriger. Voir `deriverStatutMandat()`.
// « Remplacé » n'est pas un statut du mandat : c'est une relation portée par son SUCCESSEUR.
//
// AUCUN IDENTIFIANT FOURNISSEUR (ADR-056) : ni `playiad_id`, ni `hektor_id`, ni `numero_reseau`.
//
// Champs volontairement ABSENTS, chacun pour la même raison — aucun écrivain ET aucun lecteur
// aujourd'hui, donc une colonne morte que rien ne remplirait :
//   - `type` ('simple'/'exclusif'/'semi_exclusif', vocabulaire fixé par ADR-055 §F) : AUCUN écran,
//     aucun formulaire et aucun import ne saisit le type d'un mandat. Le poser toujours NULL
//     n'exprimerait pas « mandat simple », seulement « personne n'a jamais rempli cette colonne ».
//     Il arrivera avec la saisie qui le produit — et l'exclusivité avec lui.
//   - `numero` : il vient des registres de réseau (ADR-055 §F le dit), donc d'un connecteur, donc
//     d'ADR-056 — non implémenté. Aucune unicité ne serait par ailleurs honnête : deux réseaux
//     numérotent indépendamment.
//   - `motif_resiliation` : le geste de résiliation n'existe pas ; le motif n'a donc ni écrivain ni
//     lecteur, contrairement à `resilie_le` que la dérivation du statut lit déjà.
export const mandats = pgTable(
  "mandats",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Pas de CASCADE : un bien n'est jamais supprimé (ADR-012 — archivage), et un DELETE qui
    // effacerait silencieusement l'historique contractuel serait une perte de fait juridique.
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id),
    // NULLABLE, et ce n'est pas une anomalie : c'est l'état de tout mandat signé depuis une
    // opportunité antérieure au modèle canonique. Le mandat existe, son projet n'a jamais été créé.
    projetVendeurId: uuid("projet_vendeur_id").references(() => projetsVendeur.id),
    // PRISE D'EFFET du mandat. Alimentée aujourd'hui par `biens.date_mandat`, la seule date que le
    // formulaire de signature saisisse. LIMITE ASSUMÉE : le produit ne distingue pas encore la date
    // de SIGNATURE de la date de PRISE D'EFFET — elles sont confondues dans cette unique saisie, et
    // inventer une seconde colonne toujours égale à la première ne les distinguerait pas davantage.
    dateDebut: date("date_debut").notNull(),
    // Fin de la période contractuelle. Aucun écrivain aujourd'hui (la durée n'est pas saisie), mais
    // un LECTEUR réel : `deriverStatutMandat()`. Sans elle, « contrat pour une période donnée » ne
    // serait pas exprimable — c'est le sujet même de l'entité, pas un champ d'anticipation.
    dateFin: date("date_fin"),
    // Résiliation anticipée — distincte de l'expiration, qui est l'arrivée du terme. Lue par la
    // dérivation du statut.
    resilieLe: date("resilie_le"),
    // CAS 7 d'ADR-055 : un renouvellement CRÉE une ligne qui référence celle qu'elle remplace ; il
    // ne modifie JAMAIS le mandat remplacé. C'est la même discipline qu'ADR-011 (append-only pour
    // les faits) : l'ancien mandat a réellement existé sur sa période, l'écraser effacerait une
    // partie de l'histoire du bien.
    remplaceMandatId: uuid("remplace_mandat_id").references((): AnyPgColumn => mandats.id),
    // ADR-060 §3 — nature contractuelle. NULLABLE SANS DEFAULT : un mandat antérieur au lot
    // lifecycle n'a pas de type parce que personne ne l'a saisi ; y poser `simple` affirmerait
    // une nature que personne n'a constatée. Tout writer humain postérieur l'exige.
    type: text("type"),
    // ADR-060 §12 — numéro saisi par l'humain, jamais un identifiant fournisseur (celui-ci vit dans
    // `references_externes`, ADR-056). Aucune unicité : deux réseaux numérotent indépendamment.
    numero: text("numero"),
    // ADR-060 §4 — borne d'exclusivité d'un mandat semi-exclusif. Jamais conditionnée au type par
    // un CHECK : le repo ne prouve aucune règle générale, et la figer recoderait une convention
    // réseau.
    exclusiviteJusquAu: date("exclusivite_jusqu_au"),
    // ADR-060 §8 — texte court, posé par le seul geste de résiliation. Aucune énumération : aucun
    // vocabulaire de motifs n'est constaté dans le produit.
    motifResiliation: text("motif_resiliation"),
    // CAPTURE_DONNEES_V1 (ADR-071) — cause STRUCTURÉE de la résiliation, à côté du motif libre
    // ci-dessus (inchangé) : NULL pour toute résiliation antérieure et pour tout mandat non résilié.
    // Vocabulaire : src/types/mandat.ts (CAUSES_RESILIATION).
    causeResiliation: text("cause_resiliation"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // ADR-060 — index FK : le mandat courant d'un bien (anti-jointure sur le successeur) et
    // l'historique d'un projet se lisent par ces colonnes.
    index("mandats_bien_idx").on(table.bienId),
    index("mandats_projet_vendeur_idx").on(table.projetVendeurId),
    index("mandats_remplace_idx").on(table.remplaceMandatId),
    // ADR-060 §3 — vocabulaire d'ADR-055 §F, NULL admis pour les lignes antérieures.
    check("mandats_type_check", sql`${table.type} IS NULL OR ${table.type} IN ('simple','exclusif','semi_exclusif')`),
    // ADR-060 §4 — une exclusivité ne déborde ni avant la prise d'effet ni après le terme.
    check(
      "mandats_exclusivite_coherente_check",
      sql`${table.exclusiviteJusquAu} IS NULL OR (${table.exclusiviteJusquAu} >= ${table.dateDebut} AND (${table.dateFin} IS NULL OR ${table.exclusiviteJusquAu} <= ${table.dateFin}))`
    ),
    // Un mandat ne peut pas se remplacer lui-même. Protection à UN niveau volontairement : les
    // cycles plus longs sont impossibles en pratique (un successeur référence toujours un mandat
    // déjà écrit) et les détecter exigerait un trigger récursif sans besoin démontré.
    check("mandats_pas_d_auto_remplacement_check", sql`${table.remplaceMandatId} IS NULL OR ${table.remplaceMandatId} <> ${table.id}`),
    // Une période qui finirait avant de commencer n'est pas une période.
    check("mandats_periode_coherente_check", sql`${table.dateFin} IS NULL OR ${table.dateFin} >= ${table.dateDebut}`),
    // Une résiliation antérieure à la prise d'effet ne décrit aucun fait possible.
    check("mandats_resiliation_coherente_check", sql`${table.resilieLe} IS NULL OR ${table.resilieLe} >= ${table.dateDebut}`),
    check(
      "mandats_cause_resiliation_check",
      sql`${table.causeResiliation} IS NULL OR (${table.resilieLe} IS NOT NULL AND ${table.causeResiliation} IN ('retire_par_vendeur','vendu_par_concurrent','vendu_par_vendeur','projet_abandonne','autre'))`
    ),
  ]
);

// ADR-055 §B — PARTIE DE PROJET : la relation « cette personne participe à ce projet ». C'est elle,
// et elle seule, qui fait exister le rôle : un contact est acquéreur PARCE QU'il est partie d'un
// projet acquéreur. Rien n'est stocké sur le contact — c'est tout l'objet du modèle.
//
// Vraiment N:N : un contact peut être partie de plusieurs projets (recherches successives, ou une
// recherche personnelle et une recherche familiale menées en parallèle), et un projet peut avoir
// plusieurs contacts (couple, coacquéreurs, indivision). `acquereurs` ne sait représenter ni l'un
// ni l'autre ; c'est précisément la dette que ce modèle solde.
//
// FEUILLE (ADR-054 §7) : aucun `workspace_id`. Son périmètre est celui de ses deux parents, et le
// dupliquer créerait une troisième vérité pouvant diverger. La contrepartie est que la base seule
// ne peut pas empêcher de relier un contact du workspace A à un projet du workspace B : cet
// invariant est tenu par le chemin applicatif (`ajouterPartieProjet` compare les deux périmètres et
// refuse), et prouvé par un test. Une contrainte composite l'exigerait en base, au prix exact que
// ADR-054 §7 refuse.
//
// CIBLES DÉDIÉES + `CHECK` « exactement une » (ADR-055, invariant 5), patron `taches` /
// `evenements_metier` : une partie rattache un contact à UN projet acquéreur OU à UN projet
// vendeur, jamais aux deux, jamais à aucun. Le couple polymorphe `{projet_type, projet_id}` est
// explicitement écarté par ADR-055 : il rend les FK impossibles et laisse la base incapable de
// refuser un identifiant qui ne désigne rien. Les deux colonnes sont donc nullables, et c'est le
// `CHECK` — pas leur nullabilité — qui porte l'invariant.
//
// `role` porte un vocabulaire fermé, étendu au côté vendeur par ce lot. Il a un écrivain réel des
// deux côtés (le flux de création nomme le porteur principal `acquereur` ou `vendeur`), et il est
// ce qui distingue les deux personnes d'un couple — sans lui, la ligne historique `acquereurs` ou
// `prospects_vendeurs`, qui ne décrit qu'UNE des deux identités, ne serait plus rattachable à la
// bonne. Aucun rôle de PROPRIÉTÉ juridique (`proprietaire`, `mandant`, `indivisaire`, `usufruitier`)
// n'est introduit : ADR-055 §C place ce lien sur le mandat et le projet, et aucun consommateur
// n'existe — l'inventer maintenant affirmerait un fait juridique que DOMIORA ne constate pas.
//
// `UNIQUE(projet, contact)` de chaque côté : une personne participe une fois à un projet donné.
// Changer son rôle est une mise à jour, jamais une seconde ligne — sinon un projet finirait avec
// deux vérités sur la même personne. Les lignes de l'autre côté ont leur colonne à NULL et ne
// s'y heurtent pas (deux NULL sont distincts pour un UNIQUE Postgres). Même patron que
// `secteurs_recherche_acquereur`.
export const partiesProjet = pgTable(
  "parties_projet",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Pas de CASCADE : aucun contact n'est jamais supprimé (ADR-012 — archivage), et un DELETE de
    // contact qui effacerait silencieusement sa participation à un projet serait une perte de fait.
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    // CASCADE vers son projet, même patron que `secteurs_recherche_acquereur` : une partie n'a
    // aucun sens sans le projet auquel elle rattache quelqu'un.
    projetAcquereurId: uuid("projet_acquereur_id").references(() => projetsAcquereur.id, { onDelete: "cascade" }),
    projetVendeurId: uuid("projet_vendeur_id").references(() => projetsVendeur.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "parties_projet_role_check",
      sql`${table.role} IN ('acquereur','co_acquereur','vendeur','co_vendeur')`
    ),
    // EXACTEMENT une cible — jamais zéro (une partie sans projet ne rattache personne à rien),
    // jamais deux (une même participation ne peut pas être à la fois un achat et une vente).
    // Écrit en somme d'indicatrices, comme `taches_une_seule_cible_check`, pour rester lisible
    // quand une troisième cible s'ajoutera.
    check(
      "parties_projet_une_seule_cible_check",
      sql`(
        (case when ${table.projetAcquereurId} is not null then 1 else 0 end) +
        (case when ${table.projetVendeurId} is not null then 1 else 0 end)
      ) = 1`
    ),
    unique("parties_projet_projet_contact_unique").on(table.projetAcquereurId, table.contactId),
    unique("parties_projet_projet_vendeur_contact_unique").on(table.projetVendeurId, table.contactId),
  ]
);

// ADR-060 §16 — PARTIE DE MANDAT (lot MANDATE_PARTIES_V1, M-3) : la relation « cette personne est
// partie à ce mandat », en qualité de `mandant` (celui qui confie le mandat — plusieurs pour un
// couple ou une indivision) ou de `representant` (la personne humaine qui agit pour une SCI, une
// indivision ou un mandant absent). C'est ELLE qui porte la qualité contractuelle, jamais
// `parties_projet` : un mandat peut exister sans projet vendeur (bien créé directement), et la
// participation à un projet de vente n'est pas la signature d'un contrat.
//
// Vraiment N:N : un mandat a N parties (deux mandants et un représentant), un contact peut être
// partie de plusieurs mandats (biens successifs, renouvellements — le successeur ne copie rien).
//
// FEUILLE (ADR-054 §7) : aucun `workspace_id`. Périmètre = partie → mandat → bien → workspace ;
// l'invariant « contact du même workspace que le bien » est tenu par le seul writer
// (`ajouterPartieMandat`), sous verrou, et prouvé par un test.
//
// Vocabulaire fermé à DEUX valeurs : `apporteur`, `notaire`, `proprietaire`, `usufruitier`,
// `nue_proprietaire`, `conjoint`, `personne_morale`, `dirigeant` ne sont soutenus par aucun usage
// (ADR-060 §16). Aucune entité Organisation : une personne morale est représentée par un Contact
// humain `representant` (`LEGAL_ENTITY_REQUIRED_V1 = NO`).
//
// `UNIQUE(mandat_id, contact_id)` : une personne est partie UNE fois à un mandat donné, avec un
// seul rôle — changer de rôle est une mise à jour (`modifierRolePartieMandat`), jamais une seconde
// ligne. Le moteur de fusion Contact dédouble sur cette clé (mandant > representant) avant de
// repointer, exactement comme `parties_projet`.
//
// Pas de CASCADE, ni côté mandat ni côté contact : aucun des deux n'est jamais supprimé (ADR-012),
// et une partie contractuelle qui disparaîtrait en silence serait une perte de fait juridique.
// Aucune contrainte « au moins un mandant » : un mandat importé, legacy ou en cours de saisie reste
// valide sans partie ; l'exigence, si elle vient, sera celle d'un workflow, jamais de la base.
export const partiesMandat = pgTable(
  "parties_mandat",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mandatId: uuid("mandat_id")
      .notNull()
      .references(() => mandats.id),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    role: text("role").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("parties_mandat_role_check", sql`${table.role} IN ('mandant','representant')`),
    unique("parties_mandat_mandat_contact_unique").on(table.mandatId, table.contactId),
    // Les deux sens de la relation : les parties d'un mandat, les mandats d'un contact (repoint
    // par le moteur de fusion).
    index("parties_mandat_mandat_idx").on(table.mandatId),
    index("parties_mandat_contact_idx").on(table.contactId),
  ]
);

// Premier acquéreur réel persisté (hors mocks data/clients.ts). Mêmes principes que `biens` :
// colonnes nullable sans défaut pour les champs structurés optionnels.
export const acquereurs = pgTable(
  "acquereurs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // ADR-055 — PONT vers l'identité canonique, volontairement NULLABLE et sans backfill.
    // Direction ancien -> nouveau (ADR-055, Stratégie de migration, étape 2) : cette ligne reste la
    // source de vérité de son workflow, elle pointe simplement vers la personne qu'elle décrit.
    // NULL n'est pas une anomalie : c'est l'état de TOUTES les lignes historiques. Un backfill
    // « 1 ligne = 1 contact » créerait des doublons structurels (le même humain vendeur puis
    // acquéreur donnerait deux contacts), et un rapprochement automatique sur email/téléphone
    // fusionnerait à tort deux personnes mal saisies — ADR-055 §H interdit toute fusion silencieuse.
    // Le rattachement des lignes historiques sera un geste explicite, dans son propre lot.
    // Pas de CASCADE : aucun contact n'est jamais supprimé, NO ACTION (défaut Drizzle) suffit —
    // même choix que `evenements_metier.compromis_id`.
    contactId: uuid("contact_id").references(() => contacts.id),
    // ADR-055 §B — PONT vers le projet canonique, volontairement NULLABLE et sans backfill, même
    // direction et même prudence que `contact_id` ci-dessus. Cette ligne reste la source de vérité
    // du matching, des visites et des offres ; elle pointe simplement vers le projet qu'elle décrit.
    // NULL est l'état de TOUTES les lignes antérieures : un acquéreur historique peut être une
    // recherche close, abandonnée ou saisie deux fois, et en faire mécaniquement un projet actif
    // fabriquerait des faits que personne n'a constatés. Le rattachement de l'historique est un
    // geste explicite, réservé à son propre lot.
    projetAcquereurId: uuid("projet_acquereur_id").references(() => projetsAcquereur.id),
    prenom: text("prenom").notNull(),
    nom: text("nom").notNull(),
    email: text("email").notNull(),
    telephone: text("telephone").notNull(),
    budgetMin: integer("budget_min").notNull(),
    budgetMax: integer("budget_max").notNull(),
    criteres: text("criteres").array().notNull().default([]),
    stadeProjet: text("stade_projet").notNull().default("decouverte"),
    notes: text("notes").notNull().default(""),
    datePremiereContact: date("date_premiere_contact").notNull(),
    piecesMin: integer("pieces_min"),
    surfaceMin: real("surface_min"),
    accessibiliteRequise: boolean("accessibilite_requise"),
    necessiteParking: boolean("necessite_parking"),
    necessiteExterieur: boolean("necessite_exterieur"),
    // CAPTURE_DONNEES_V1 (ADR-071) — NULL = inconnu. Fait du dossier, jamais un critère de
    // compatibilité (absent de projets_acquereur et du moteur ADR-034).
    bienAVendre: boolean("bien_a_vendre"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
    // Même principe que biens.archiveLe (ADR-012).
    archiveLe: timestamp("archive_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "acquereurs_stade_projet_check",
      sql`${table.stadeProjet} IN ('decouverte','recherche_active','offre','compromis','acte')`
    ),
  ]
);

// Secteurs de recherche géographique d'un acquéreur (ADR-035) — une ligne par commune/
// arrondissement recherché. codeInsee est l'identifiant canonique (citycode IGN, chaîne, jamais un
// entier : la Corse porte des codes non numériques "2A"/"2B") sur lequel porte toute comparaison de
// compatibilité géographique (src/lib/compatibilite/) ; nomCommune/codePostal ne servent qu'à
// l'affichage, jamais comparés. Une ligne n'est insérée qu'après vérification serveur fraîche du
// citycode auprès de l'IGN (verifierCommune, jamais une confiance aveugle dans trois hidden inputs
// soumis par le client). acquereurId est une vraie FK CASCADE : un acquéreur supprimé (jamais en
// pratique, archivage seulement — ADR-012) n'entraîne aucune ligne orpheline.
export const secteursRechercheAcquereur = pgTable(
  "secteurs_recherche_acquereur",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id, { onDelete: "cascade" }),
    codeInsee: text("code_insee").notNull(),
    nomCommune: text("nom_commune").notNull(),
    codePostal: text("code_postal").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("secteurs_recherche_acquereur_id_code_insee_unique").on(table.acquereurId, table.codeInsee)]
);

// Repères relationnels d'un acquéreur (VALUE-06) — petits faits relationnels explicitement
// enregistrés par le conseiller : préférence de contact, préférence relationnelle, centre
// d'intérêt. Jamais extraits d'un texte libre, jamais déduits par un modèle : aucun chemin de
// création automatique n'existe (ADR-008). Aucune catégorie « projet » : les critères du projet
// immobilier ont déjà leurs colonnes canoniques (acquereurs.*, secteurs_recherche_acquereur), et
// un repère libre y créerait une seconde vérité que le moteur de compatibilité ne lirait jamais.
//
// `utilisable_communication` est NOT NULL DEFAULT false VOLONTAIREMENT : ici `false` signifie « le
// conseiller n'a pas explicitement autorisé cet usage », un refus par défaut réel — jamais une
// valeur inconnue. ADR-009 (`NULL` ≠ `false`) vise les booléens métier dont l'absence de réponse
// est signifiante, ce qui n'est pas le cas d'une autorisation : ne jamais rendre cette colonne
// nullable sans nouvelle décision métier. `true` signifie seulement que le repère PEUT être
// considéré par une future fonction de personnalisation ; aucun code de VALUE-06 ne le consomme.
//
// acquereurId est une vraie FK CASCADE (même rationale que secteurs_recherche_acquereur).
// archive_le suit le patron ADR-012 (jamais de DELETE), modifie_le le patron ADR-029/ADR-021
// (nullable, posé uniquement par une correction, aucun historique de versions).
export const reperesRelationnelsAcquereur = pgTable(
  "reperes_relationnels_acquereur",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id, { onDelete: "cascade" }),
    categorie: text("categorie").notNull(),
    libelle: text("libelle").notNull(),
    provenance: text("provenance").notNull(),
    utilisableCommunication: boolean("utilisable_communication").notNull().default(false),
    archiveLe: timestamp("archive_le", { withTimezone: true }),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "reperes_relationnels_acquereur_categorie_check",
      sql`${table.categorie} IN ('preference_contact','preference_relationnelle','centre_interet','autre')`
    ),
    check(
      "reperes_relationnels_acquereur_provenance_check",
      sql`${table.provenance} IN ('indique_par_le_client','observe_lors_d_un_echange','saisi_par_le_conseiller')`
    ),
  ]
);

// Notes libres sur un bien réel. Contrairement à actions/memoireContextuelle, bienId est une
// vraie FK : une note ne peut être créée que depuis la fiche d'un bien déjà réel (pas de
// formulaire équivalent sur un bien mocké), donc pas de cas mixte id-mock/id-réel à accommoder.
// Pas de modifieLe : append-only, aucune édition prévue pour l'instant.
// CAPTURE_DONNEES_V1 (ADR-071) — historique des prix affichés, en AJOUT SEUL : une ligne par
// changement effectif de `biens.prix`, écrite dans la MÊME transaction que la modification
// (`modifierBien`, seul writer du prix). Jamais de backfill : la première ligne d'un bien date du
// premier changement postérieur à ADR-071, le prix initial reste lisible sur `ancien_prix`.
// CASCADE depuis biens comme notes_bien : aucun bien n'est supprimé en pratique (archivage), mais
// une fixture de test qui en supprime un ne doit pas être bloquée par son historique.
// FEUILLE de `biens` (ADR-054) : aucune colonne `workspace_id` propre, le périmètre est celui du bien.
export const historiquePrixBien = pgTable(
  "historique_prix_bien",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    ancienPrix: integer("ancien_prix").notNull(),
    nouveauPrix: integer("nouveau_prix").notNull(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("historique_prix_bien_bien_idx").on(table.bienId, table.modifieLe),
    check("historique_prix_bien_changement_effectif_check", sql`${table.ancienPrix} <> ${table.nouveauPrix}`),
  ]
);

export const notesBien = pgTable("notes_bien", {
  id: uuid("id").primaryKey().defaultRandom(),
  bienId: uuid("bien_id")
    .notNull()
    .references(() => biens.id, { onDelete: "cascade" }),
  contenu: text("contenu").notNull(),
  creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
});

// Document réel attaché à un bien. bienId est une vraie FK, même rationale que notes_bien : un
// document n'est attachable que depuis la fiche d'un bien déjà réel. cleStockage est un
// identifiant opaque généré côté serveur (jamais dérivé d'un nom fourni par l'utilisateur) — le
// chemin physique sur disque est reconstruit uniquement dans src/lib/stockageDocuments.ts à
// partir de STORAGE_ROOT + cleStockage. Le FICHIER reste append-only comme notes_bien/
// comptes_rendus_visite (ADR-011/ADR-013) : aucune suppression, aucune ré-upload en V1 — mais
// depuis ADR-029, les MÉTADONNÉES de classement (colonnes ci-dessous, hors bienId/nom/
// nomFichierOriginal/cleStockage/tailleOctets/typeMime/creeLe qui décrivent le fichier lui-même)
// sont corrigibles via documentBienRepository.corrigerClassementDocumentBien : une erreur de
// classement (mauvais bien, mauvaise catégorie, mauvais rattachement) ne doit jamais être
// irréversible. modifieLe (nullable, posé uniquement par une correction) suit le même patron que
// remuneration.modifieLe (ADR-021) — pas de table de versions séparée, la valeur courante fait
// foi, aucun historique des corrections n'est demandé.
export const documentsBien = pgTable(
  "documents_bien",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Corrigible (ADR-029) : un document mal classé sur le mauvais bien (retour terrain — agents
    // mélangeant les pièces de plusieurs dossiers) doit pouvoir être réattribué sans toucher au
    // fichier physique, qui ne dépend que de cleStockage.
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    nom: text("nom").notNull(),
    categorie: text("categorie").notNull().default("autre"),
    nomFichierOriginal: text("nom_fichier_original").notNull(),
    cleStockage: text("cle_stockage").notNull(),
    tailleOctets: integer("taille_octets").notNull(),
    typeMime: text("type_mime").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    // Vocabulaire produit Atlas (src/types/documentBien.ts, TYPES_DOCUMENT) — liste fermée mais
    // volontairement non exhaustive juridiquement, jamais une affirmation d'obligation légale.
    // NULL = non classé finement (seule `categorie` connue). typeDocumentDetail : texte libre,
    // pertinent uniquement pour typeDocument = 'autre' (même patron que origineLead/
    // origineLeadDetail, ADR-027) — jamais une seconde façon d'écrire un type déjà couvert par la
    // liste fermée.
    typeDocument: text("type_document"),
    typeDocumentDetail: text("type_document_detail"),
    // Date du document lui-même (émission/réalisation), distincte de creeLe (date d'upload dans
    // Atlas) — les deux ne coïncident quasiment jamais en pratique (un DPE réalisé il y a 3 mois
    // uploadé aujourd'hui). NULL = date du document inconnue, jamais assimilée à creeLe.
    dateDocument: date("date_document"),
    // Pertinent uniquement pour les diagnostics à durée de vie légale — NULL = validité inconnue,
    // jamais interprété comme "valide indéfiniment". Aucune durée légale n'est calculée depuis
    // cette colonne dans cette passe (ADR-029) : uniquement une date saisie manuellement.
    dateFinValidite: date("date_fin_validite"),
    // Rattachements additionnels à bienId (ADR-029), indépendants et cumulables — jamais le
    // patron "une seule cible" de `taches` (CHECK <= 1) : un document peut légitimement porter
    // bienId ET acquereurId en même temps (ex. une CNI acquéreur rattachée à la fois au dossier du
    // bien et à la personne). ON DELETE SET NULL (pas cascade, même rationale que
    // compromis.offreId, ADR-016) : un document reste consultable même si la cible d'un
    // rattachement venait à disparaître, le document est plus fondamental que ce lien. Cohérence
    // croisée (compromisId doit appartenir à bienId, acquereurId cohérent avec le compromis,
    // prospectVendeurId cohérent avec le bien converti) portée par
    // src/lib/documents/coherenceRattachementDocument.ts (validerCoherenceRattachementsDocument),
    // appelée par les Server Actions — aucune de ces règles n'est
    // exprimable en CHECK SQL (comparaisons inter-tables), même séparation que
    // offres.statut/compromis.offreId (ADR-015/016).
    compromisId: uuid("compromis_id").references(() => compromis.id, { onDelete: "set null" }),
    acquereurId: uuid("acquereur_id").references(() => acquereurs.id, { onDelete: "set null" }),
    prospectVendeurId: uuid("prospect_vendeur_id").references(() => prospectsVendeurs.id, {
      onDelete: "set null",
    }),
    // VISIT_SIGNED_FORM_V1 (ADR-063) — rattachement cumulatif au même patron que les trois ci-dessus
    // (SET NULL, jamais un CASCADE : le document reste plus fondamental que ce lien). Permet au bon
    // de visite signé d'apparaître dans l'onglet Documents du bien ET d'être retrouvable directement
    // par visite_id, sans dupliquer le fichier ni introduire un second système de stockage.
    visiteId: uuid("visite_id").references(() => visites.id, { onDelete: "set null" }),
    // Déclaratif, texte libre (ADR-029) : ce que le document prétend concerner, jamais extrait
    // automatiquement (aucun OCR/LLM dans cette passe). Terrain de comparaison humaine future avec
    // biens.nomCopropriete/biens.adresse (anti-mauvais-dossier — retour terrain : documents reçus
    // pour la mauvaise copropriété).
    coproprieteDeclaree: text("copropriete_declaree"),
    adresseDeclaree: text("adresse_declaree"),
    // Provenance texte libre (ADR-029) : d'où vient le document (agent, vendeur, acquéreur,
    // notaire, syndic...) — pas de vocabulaire fermé, l'usage réel n'est pas encore assez connu
    // pour figer une liste.
    provenance: text("provenance"),
    // État de VÉRIFICATION DU CLASSEMENT (ADR-029) — distinct de l'état de contrôle d'une exigence
    // de checklist (present/manquant/a_verifier/non_applicable/perime/incoherent), qui reste
    // entièrement dérivé et jamais stocké (src/lib/documents/checklistDossier.ts). Cette colonne ne
    // porte qu'un jugement du conseiller sur le rattachement/classement lui-même : 'rejete' signale
    // un classement explicitement incorrect (le moteur de checklist en dérive alors 'incoherent'
    // pour l'exigence concernée) — jamais déduit automatiquement.
    etatVerification: text("etat_verification").notNull().default("non_verifie"),
    modifieLe: timestamp("modifie_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "documents_bien_categorie_check",
      sql`${table.categorie} IN ('mandat','diagnostic','copropriete','technique','commercial','compromis','autre')`
    ),
    check(
      "documents_bien_type_document_check",
      sql`${table.typeDocument} IS NULL OR ${table.typeDocument} IN (
        'cni','justificatif_domicile','rib',
        'titre_propriete','plan','taxe_fonciere',
        'dpe','amiante','plomb','electricite','gaz','carrez','termites','erp','assainissement',
        'reglement_copropriete','edd','pv_ag','pre_etat_date','fiche_synthetique','carnet_entretien','procedures_syndic',
        'mandat','offre_achat','compromis','avenant',
        'attestation_financement','offre_pret',
        'courrier_notaire','projet_acte',
        'bon_visite',
        'autre'
      )`
    ),
    check(
      "documents_bien_etat_verification_check",
      sql`${table.etatVerification} IN ('non_verifie','confirme','a_verifier','rejete')`
    ),
  ]
);

// Galerie photo réelle d'un bien (ADR-052) — table dédiée, distincte de documents_bien : une photo
// n'a ni catégorie juridique, ni rattachement compromis/acquéreur/prospect vendeur, et surtout
// supporte une opération que documents_bien n'a jamais implémentée (suppression). Mélanger les deux
// aurait importé un vocabulaire et un cycle de vie qui ne correspondent pas à une photo.
//
// cleStockage désigne l'ORIGINAL (photos/originaux/<cleStockage>) et sert aussi de base au nom de
// la version optimisée (photos/optimisees/<cleStockage>.webp) — un seul identifiant opaque généré
// côté serveur pour les deux fichiers, jamais dérivé d'un nom fourni par l'utilisateur (même
// garantie que documents_bien.cleStockage).
//
// largeur/hauteur volontairement absentes (ADR-052) : Sharp les lit pendant la validation/
// optimisation, mais aucune fonctionnalité V1 ne les consomme (rendu en `fill` + ratio CSS fixe,
// comme PropertyVisual) — les ajouter maintenant aurait posé une ambiguïté prématurée (dimensions
// originales vs après auto-orientation vs optimisées) pour un gain nul. Migration additive triviale
// si un besoin produit apparaît.
//
// ordre : entier NON unique (ADR-052) — filet de simplicité volontaire, jamais de contrainte
// UNIQUE(bienId, ordre) qui imposerait une transaction de swap à chaque réorganisation. Le tri
// total ordre ASC, creeLe ASC, id ASC (identique en galerie et pour la photo principale) reste
// déterministe même en cas de collision d'ordre — voir photoBienRepository.ts.
//
// Photo principale : DÉRIVÉE (MIN de ce tri total), aucune colonne est_principale — source de
// vérité unique, aucun invariant d'unicité supplémentaire à maintenir : « définir comme
// principale » est une réorganisation (déplacement en position 0), pas une mutation d'un flag
// séparé qui pourrait diverger de l'ordre réel.
export const photosBien = pgTable(
  "photos_bien",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    cleStockage: text("cle_stockage").notNull(),
    nomFichierOriginal: text("nom_fichier_original").notNull(),
    typeMimeOriginal: text("type_mime_original").notNull(),
    tailleOctetsOriginal: integer("taille_octets_original").notNull(),
    hashSha256: text("hash_sha256").notNull(),
    ordre: integer("ordre").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "photos_bien_type_mime_original_check",
      sql`${table.typeMimeOriginal} IN ('image/jpeg','image/png','image/webp')`
    ),
    check("photos_bien_taille_octets_original_check", sql`${table.tailleOctetsOriginal} > 0`),
    check("photos_bien_ordre_check", sql`${table.ordre} >= 0`),
    // Couvre exactement le tri utilisé par la galerie et la résolution de la photo principale —
    // pas de contrainte d'unicité (voir commentaire ci-dessus).
    index("photos_bien_bien_id_ordre_cree_le_id_idx").on(table.bienId, table.ordre, table.creeLe, table.id),
  ]
);

// Entité métier minimale « visite » (ADR-040) — une rencontre immobilière planifiée entre UN Bien
// et UN Acquéreur, distincte à la fois de l'événement Google Calendar (jamais persisté comme fait
// métier, seulement mis en cache de résolution via memoire_contextuelle) et de comptes_rendus_visite
// (le compte rendu APRÈS coup, table séparée, jamais fusionnée ici — voir plus bas). bien_id/
// acquereur_id sont de vraies FK NOT NULL : jamais de visite Atlas pour un bien/acquéreur mocké,
// aucun fallback (le repository refuse la matérialisation si l'un des deux id n'est pas un vrai
// UUID persisté). rendez_vous_calendar_id (ex. "gcal-xxxx" ou un id mock) reste une simple
// référence vers la source externe, jamais la PK métier — la Visite possède son propre id. UNIQUE
// dessus : garantie DB qu'un même rendez-vous Calendar ne matérialise jamais deux visites (double
// clic, double onglet), pas seulement un find-before-insert applicatif.
export const visites = pgTable(
  "visites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id, { onDelete: "cascade" }),
    // Jour prévu de la visite — un simple `date`, jamais un `timestamptz` : même convention que
    // dateVisite/dateOffre/dateMandat/dateSignature dans ce schéma, toutes des dates civiles d'un
    // fait commercial, jamais un instant précis. `heure` (RendezVous.heure) reste une donnée
    // d'affichage Calendar éphémère, jamais persistée ici.
    datePrevue: date("date_prevue").notNull(),
    statut: text("statut").notNull().default("planifiee"),
    // VISIT_NATIVE_LIFECYCLE_V1 (ADR-063) — NULLABLE : Calendar devient une représentation de
    // planification externe FACULTATIVE, jamais l'identité métier primaire. Une Visite native créée
    // sans rendez-vous Calendar a cette colonne à NULL en permanence, pas seulement transitoirement.
    // L'unicité (ci-dessous) devient un index partiel : NULL n'est jamais comparé à NULL par
    // Postgres, donc plusieurs Visites natives sans Calendar coexistent librement.
    rendezVousCalendarId: text("rendez_vous_calendar_id"),
    // ADR-063 §7 — aucune des deux transitions terminales ne datait jusqu'ici son propre
    // franchissement (seul `creeLe` existait). Postées UNIQUEMENT par le writer central de
    // transition, jamais recalculées depuis `datePrevue` (qui reste une intention, pas un fait).
    realiseeLe: timestamp("realisee_le", { withTimezone: true }),
    annuleeLe: timestamp("annulee_le", { withTimezone: true }),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("visites_statut_check", sql`${table.statut} IN ('planifiee','realisee','annulee')`),
    // Partiel (ADR-063 §4) : remplace l'ancien `unique(...)` NOT NULL — un même rendez-vous
    // Calendar ne matérialise toujours jamais deux Visites, mais NULL n'est plus contraint.
    uniqueIndex("visites_rendez_vous_calendar_id_unique")
      .on(table.rendezVousCalendarId)
      .where(sql`${table.rendezVousCalendarId} IS NOT NULL`),
  ]
);

// Compte rendu après une visite. bienId/acquereurId sont de vraies FK, même rationale que
// notes_bien : un compte rendu n'est créable que depuis /visites/[id]/preparer, où bien et
// acquéreur sont déjà résolus et réels. dateVisite (date réelle de la visite, préremplie depuis
// le rendez-vous mais modifiable) est volontairement distincte de creeLe (instant de saisie).
// Pas de modifieLe : append-only, aucune édition prévue pour l'instant.
// visiteId (ADR-040) : nullable — un compte rendu créé avant ADR-040 n'a et n'aura jamais de
// visite liée (aucun backfill par proximité de date, jamais une inférence). ON DELETE SET NULL :
// le compte rendu reste le fait historique append-only, il ne doit jamais disparaître si sa
// visite venait à être supprimée (même rationale que compromis.offreId, ADR-016).
export const comptesRendusVisite = pgTable(
  "comptes_rendus_visite",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id, { onDelete: "cascade" }),
    visiteId: uuid("visite_id").references(() => visites.id, { onDelete: "set null" }),
    dateVisite: date("date_visite").notNull(),
    retour: text("retour").notNull(),
    interet: text("interet").notNull().default("inconnu"),
    // CAPTURE_DONNEES_V1 (ADR-071) — objections en liste fermée (vide pour tout compte rendu
    // antérieur, jamais de backfill depuis `retour`) et suite donnée par l'acquéreur (NULL = non
    // renseignée, jamais inventée). Valeurs autorisées : src/types/compteRenduVisite.ts.
    objections: text("objections").array().notNull().default([]),
    suite: text("suite"),
    prochaineEtape: text("prochaine_etape"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "comptes_rendus_visite_interet_check",
      sql`${table.interet} IN ('interesse','a_reflechir','pas_interesse','inconnu')`
    ),
    check(
      "comptes_rendus_visite_objections_check",
      sql`${table.objections} <@ ARRAY['prix','travaux','luminosite','emplacement','surface','agencement','bruit','autre']::text[]`
    ),
    check(
      "comptes_rendus_visite_suite_check",
      sql`${table.suite} IS NULL OR ${table.suite} IN ('seconde_visite','offre','a_relancer','sans_suite')`
    ),
    // ADR-063 §"ACCOUNT_REPORT_CARDINALITY" — 0..1 compte rendu par Visite, désormais garanti en
    // base (défense en profondeur, même discipline que compromis_bien_id_en_cours_unique,
    // ADR-047) : jusqu'ici seul l'unique chemin d'écriture applicatif le garantissait. Partiel :
    // `visite_id` reste NULL pour tout compte rendu antérieur à ADR-040, jamais contraint.
    uniqueIndex("comptes_rendus_visite_visite_id_unique")
      .on(table.visiteId)
      .where(sql`${table.visiteId} IS NOT NULL`),
  ]
);

// VISIT_SIGNED_FORM_V1 (ADR-063) — le BON est l'instance/version de document, distincte de l'ACTE de
// signature (signaturesBonVisite ci-dessous). Une Visite peut porter 0..N bons (une correction crée
// une nouvelle version, jamais un UPDATE du contenu figé une fois signé — §11/§12/§33 du brief) :
// CASCADE depuis visites (comme comptesRendusVisite.bienId/acquereurId ci-dessus, jamais SET NULL —
// contrairement à comptesRendusVisite.visiteId, un bon sans sa Visite n'a structurellement aucun
// sens, il n'existe pas de bon "hérité" d'avant cette table).
export const bonsVisite = pgTable(
  "bons_visite",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    visiteId: uuid("visite_id")
      .notNull()
      .references(() => visites.id, { onDelete: "cascade" }),
    // Versionnement (§12) : v1, v2... pour une même Visite. `UNIQUE(visite_id, version)` ci-dessous.
    // Le suivant est calculé sous verrou de la Visite (verrouillerVisite, visiteRepository.ts) —
    // jamais une course entre deux créations concurrentes de version.
    version: integer("version").notNull(),
    statut: text("statut").notNull().default("brouillon"),
    templateVersion: text("template_version").notNull(),
    // Snapshot figé (§5) : Visite/Bien/Conseiller/texte du template RÉELLEMENT présenté — jamais
    // recalculé après coup. Éditable tant que `statut = 'brouillon'` (modifierBrouillonBonVisite),
    // gelé définitivement à la signature (aucun writer ne le touche plus après `statut = 'signe'`).
    contenuSnapshot: jsonb("contenu_snapshot").$type<SnapshotBonVisite>().notNull(),
    // Document PDF final, posé UNIQUEMENT à la signature (jamais pour un brouillon, §19). SET NULL
    // (comme documentsBien.compromisId) : le bon reste le fait historique même si sa ligne
    // documents_bien venait un jour à disparaître.
    documentId: uuid("document_id").references(() => documentsBien.id, { onDelete: "set null" }),
    // SHA-256 hexadécimal du PDF final exact (§16) — lie immuablement la preuve au fichier. NULL
    // tant qu'aucun document final n'existe (brouillon).
    hashDocument: text("hash_document"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    signeLe: timestamp("signe_le", { withTimezone: true }),
    annuleLe: timestamp("annule_le", { withTimezone: true }),
  },
  (table) => [
    check("bons_visite_statut_check", sql`${table.statut} IN ('brouillon','signe','annule')`),
    // §11 — cohérence structurelle des trois états : un bon signé a exactement documentId + hash +
    // signeLe posés, jamais annuleLe ; un bon annulé a annuleLe posé, jamais documentId/hash/signeLe
    // (§34 — seul un brouillon peut être annulé) ; un brouillon n'a aucun des quatre.
    check(
      "bons_visite_coherence_statut_check",
      sql`(
        (${table.statut} = 'brouillon' AND ${table.documentId} IS NULL AND ${table.hashDocument} IS NULL AND ${table.signeLe} IS NULL AND ${table.annuleLe} IS NULL)
        OR (${table.statut} = 'signe' AND ${table.documentId} IS NOT NULL AND ${table.hashDocument} IS NOT NULL AND ${table.signeLe} IS NOT NULL AND ${table.annuleLe} IS NULL)
        OR (${table.statut} = 'annule' AND ${table.documentId} IS NULL AND ${table.hashDocument} IS NULL AND ${table.signeLe} IS NULL AND ${table.annuleLe} IS NOT NULL)
      )`
    ),
    unique("bons_visite_visite_version_unique").on(table.visiteId, table.version),
  ]
);

// Acte de signature individuel (§3, multi-signataire dès V1 — schéma seulement, le parcours UI V1
// ne collecte qu'un signataire principal, §23). CASCADE depuis bonsVisite : une signature n'a aucun
// sens sans son bon, contrairement à documentsBien (rattachement cumulatif indépendant).
export const signaturesBonVisite = pgTable(
  "signatures_bon_visite",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bonVisiteId: uuid("bon_visite_id")
      .notNull()
      .references(() => bonsVisite.id, { onDelete: "cascade" }),
    // Nullable (§4) : le signataire peut ne pas encore être un Contact canonique. NO ACTION (comme
    // acquereurs.contactId) : aucun Contact n'est jamais supprimé physiquement (ADR-012).
    contactId: uuid("contact_id").references(() => contacts.id),
    roleSignataire: text("role_signataire").notNull().default("principal"),
    // Snapshot figé au moment de la signature (§5/§31) — jamais reconstruit depuis Contact courant,
    // même si le Contact change/fusionne ensuite (testé, §51).
    nomSnapshot: text("nom_snapshot").notNull(),
    prenomSnapshot: text("prenom_snapshot"),
    emailSnapshot: text("email_snapshot"),
    // V1 : une seule valeur possible ("domiora", signature tactile native, §9) — le schéma accepte
    // structurellement un futur fournisseur externe (externalSignatureId ci-dessous), sans
    // affirmation eIDAS/qualifiée (§7/§21 ADR-063).
    provider: text("provider").notNull().default("domiora"),
    externalSignatureId: text("external_signature_id"),
    // Image de la signature tactile, stockée via le même mécanisme que documentsBien
    // (stockageDocuments.ts) — jamais un data URL en base, jamais un second système de fichiers.
    signatureCleStockage: text("signature_cle_stockage").notNull(),
    // Consentement explicite (§10) conservé comme fait daté, jamais précoché, jamais déduit.
    consentementConfirmeLe: timestamp("consentement_confirme_le", { withTimezone: true }).notNull(),
    signeLe: timestamp("signe_le", { withTimezone: true }).notNull().defaultNow(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "signatures_bon_visite_role_check",
      sql`${table.roleSignataire} IN ('principal','secondaire')`
    ),
    check("signatures_bon_visite_provider_check", sql`${table.provider} IN ('domiora')`),
  ]
);

// Offre structurée sur un bien (ADR-015). bienId/acquereurId sont de vraies FK, même rationale
// que comptes_rendus_visite. montant/acquereurId/bienId/dateOffre sont immuables après création :
// une nouvelle proposition = une nouvelle ligne, jamais une édition. statut est le seul champ
// mutable (UPDATE en place, comme actions.statut), transitions unidirectionnelles depuis
// 'en_cours' uniquement — validées côté Server Action, pas en CHECK SQL. Couplage unidirectionnel
// avec biens.offreEnCoursLe : créer une offre le pose, mais aucun changement de statut ne le
// modifie (voir src/actions/offre.ts).
// dateDecision/motifPerte (ADR-020) : posés atomiquement avec statut lors de la transition finale
// (acceptee/refusee/retiree — voir TransitionFinaleOffre, src/lib/offreRepository.ts). Nullables
// sans corrélation CHECK avec statut : les lignes historiques créées avant cette fonctionnalité
// restent valides sans date ni motif (aucun backfill), une contrainte "statut final => date/motif
// non nul" les casserait. motif_perte : CHECK sur la valeur uniquement (vocabulaire MotifPerte),
// jamais sur son obligation, qui reste entièrement portée par la Server Action.
// ADR-061 (lot OFFER_LIFECYCLE_FOUNDATION_V1) — `offres` est désormais la SOURCE DE VÉRITÉ du
// cycle de vie : transitions sous verrou du bien (`deciderOffre`, offreRepository.ts), `caduque` =
// clôture explicite d'une acceptation (jamais une réécriture en refusée/retirée), motif système
// `autre_offre_acceptee` posé par l'acceptation d'une offre concurrente. Le couplage vers
// `biens.offre_en_cours_le` est ROMPU : le domaine Offre ne l'écrit plus. Aucune unicité SQL sur
// `acceptee` (V1 : invariant applicatif sous verrou du bien, ADR-061 §7 — les lignes historiques
// incohérentes restent lisibles). Index FK posés avec les premiers lecteurs scoped.
export const offres = pgTable(
  "offres",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id, { onDelete: "cascade" }),
    montant: integer("montant").notNull(),
    dateOffre: date("date_offre").notNull(),
    statut: text("statut").notNull().default("en_cours"),
    dateValidite: date("date_validite"),
    dateDecision: date("date_decision"),
    motifPerte: text("motif_perte"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("offres_statut_check", sql`${table.statut} IN ('en_cours','acceptee','refusee','retiree','caduque')`),
    check(
      "offres_motif_perte_check",
      sql`${table.motifPerte} IS NULL OR ${table.motifPerte} IN ('financement_refuse','acquereur_se_retire','vendeur_se_retire','desaccord_prix','juridique_administratif','delai_calendrier','autre','autre_offre_acceptee')`
    ),
    index("offres_bien_idx").on(table.bienId),
    index("offres_acquereur_idx").on(table.acquereurId),
  ]
);

// Compromis structuré sur un bien (ADR-016). bienId/acquereurId sont de vraies FK, même rationale
// que offres. offreId nullable (ON DELETE SET NULL, pas cascade : un compromis ne doit jamais
// disparaître si son offre d'origine venait à être supprimée) — un compromis peut être marqué
// directement sans offre structurée préalable. prixConvenu/bienId/acquereurId/offreId/
// dateSignature immuables après création : une nouvelle signature = une nouvelle ligne. statut
// est le seul champ mutable (UPDATE en place, comme offres.statut), transitions
// unidirectionnelles depuis 'en_cours' uniquement — validées côté Server Action. Un seul
// compromis 'en_cours' par bien à la fois : garde applicative, pas une contrainte SQL. Couplage
// unidirectionnel avec biens.compromisSigneLe : créer un compromis le pose, mais aucun changement
// de statut ne le modifie (voir src/actions/compromis.ts).
// dateActe (prévue) et dateActeReelle (constatée) sont deux champs distincts et jamais fusionnés
// (ADR-017) : dateActe ne change jamais après création, dateActeReelle n'est posée qu'au passage
// à 'realise', atomiquement avec le changement de statut. Distinction conservée pour permettre
// plus tard un suivi de pipeline/délais/CA prévisionnel vs réalisé — aucun calcul de ce type
// n'existe dans cette passe.
// Lien explicite visite -> offre (ADR-019), many-to-many via table de jonction : plusieurs
// comptes rendus peuvent précéder une même offre, et un même compte rendu peut aussi précéder
// plusieurs offres successives (une offre refusée n'empêche pas une nouvelle offre du même
// acquéreur sur le même bien). Cascade des deux côtés (contrairement à compromis.offreId en SET
// NULL) : une ligne de liaison n'a aucun sens indépendamment de l'offre et du compte rendu
// qu'elle relie — elle disparaît avec l'un ou l'autre. Correspondance bienId/acquereurId et
// dateVisite <= dateOffre : validées côté Server Action (jamais en CHECK SQL, même principe que
// offres.statut/compromis.statut), car ce sont des comparaisons entre deux tables. La contrainte
// unique, elle, ne porte que sur les colonnes de cette table : elle reste en base comme dernier
// filet de sécurité contre un doublon.
export const offreVisites = pgTable(
  "offre_visites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    offreId: uuid("offre_id")
      .notNull()
      .references(() => offres.id, { onDelete: "cascade" }),
    compteRenduVisiteId: uuid("compte_rendu_visite_id")
      .notNull()
      .references(() => comptesRendusVisite.id, { onDelete: "cascade" }),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("offre_visites_offre_id_compte_rendu_visite_id_unique").on(
      table.offreId,
      table.compteRenduVisiteId
    ),
  ]
);

export const compromis = pgTable(
  "compromis",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id, { onDelete: "cascade" }),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id, { onDelete: "cascade" }),
    offreId: uuid("offre_id").references(() => offres.id, { onDelete: "set null" }),
    prixConvenu: integer("prix_convenu").notNull(),
    dateSignature: date("date_signature").notNull(),
    dateActe: date("date_acte"),
    dateActeReelle: date("date_acte_reelle"),
    // dateAnnulation/motifAnnulation (ADR-020) : posés atomiquement avec statut uniquement lors de
    // la transition vers 'annule' (marquerCompromisAnnule) — 'realise' continue d'utiliser
    // exclusivement dateActeReelle, jamais ces deux colonnes. Même absence de corrélation CHECK
    // avec statut qu'offres.dateDecision/motifPerte, pour la même raison (pas de backfill).
    dateAnnulation: date("date_annulation"),
    motifAnnulation: text("motif_annulation"),
    statut: text("statut").notNull().default("en_cours"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("compromis_statut_check", sql`${table.statut} IN ('en_cours','realise','annule')`),
    check(
      "compromis_motif_annulation_check",
      sql`${table.motifAnnulation} IS NULL OR ${table.motifAnnulation} IN ('financement_refuse','acquereur_se_retire','vendeur_se_retire','desaccord_prix','juridique_administratif','delai_calendrier','autre')`
    ),
    // ADR-047 — défense en profondeur : "une Offre acceptée, origine d'au plus un Compromis"
    // (ADR-045) n'était portée que par ajouterCompromisAction. offreId nullable : plusieurs
    // compromis directs (sans offre structurée) coexistent légitimement avec plusieurs NULL,
    // comportement standard PostgreSQL sous UNIQUE classique.
    unique("compromis_offre_id_unique").on(table.offreId),
    // Un seul Compromis "en_cours" par Bien — jamais UNIQUE(bienId) classique (des compromis
    // "realise"/"annule" historiques coexistent légitimement) : même patron d'index unique
    // partiel déjà utilisé par compatibilites_a_resynchroniser_bien_en_attente_unique.
    uniqueIndex("compromis_bien_id_en_cours_unique")
      .on(table.bienId)
      .where(sql`${table.statut} = 'en_cours'`),
  ]
);

// Traçabilité des transmissions du Pack Notaire (ADR-049) — Atlas ne transporte AUCUN fichier ici :
// une ligne représente uniquement la déclaration explicite du conseiller "j'ai transmis cette
// sélection à cette étude", après un envoi réalisé par son canal externe habituel. Fait historique
// immuable (aucune Server Action de modification/suppression) : une correction se traduit toujours
// par une nouvelle ligne. compromisId sans onDelete (NO ACTION, même choix déjà fait pour
// evenements_metier.compromis_id) : aucun DELETE physique de compromis n'existe dans le code de
// production (vérifié exhaustivement), et une transmission ne doit jamais disparaître
// silencieusement avec son Compromis si ce chemin apparaissait un jour. cleIdempotence générée
// côté client (même pattern que envoisEmail) mais en colonne UNIQUE séparée de id, pas en PK
// fournie par le client — un double submit ne crée jamais deux lignes. manifesteSnapshot (premier
// usage JSONB du projet) fige documents/hashes/manifeste texte au moment T ; manifesteVersion est
// la SEULE source de vérité du format (le JSON ne duplique pas un champ version interne).
export const transmissionsDossierNotaire = pgTable(
  "transmissions_dossier_notaire",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    compromisId: uuid("compromis_id")
      .notNull()
      .references(() => compromis.id),
    cleIdempotence: uuid("cle_idempotence").notNull(),
    etudeNom: text("etude_nom").notNull(),
    destinataireNom: text("destinataire_nom"),
    destinataireEmail: text("destinataire_email"),
    transmisLe: timestamp("transmis_le", { withTimezone: true }).notNull(),
    creeParEmail: text("cree_par_email").notNull(),
    manifesteVersion: integer("manifeste_version").notNull().default(1),
    manifesteSnapshot: jsonb("manifeste_snapshot").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("transmissions_dossier_notaire_cle_idempotence_unique").on(table.cleIdempotence)]
);

// Racine du dossier fiscal (ADR-023). Mono-dossier aujourd'hui, même patron que connexions_google
// (ADR-006) : une seule ligne id='default', créée à la demande par le repository (jamais en
// migration/seed). profil_fiscal/historique_amorcage/rfr_foyer référencent cette table plutôt que
// d'exister isolément : le jour où Atlas gère plusieurs conseillers, un futur rattachement
// conseiller -> dossier_fiscal (1:1 ou N:1) sera additif — aucune de ces trois tables n'a besoin
// d'être retouchée, seul dossier_fiscal gagnera une colonne conseillerId.
//
// ADR-054 — appartenance NON TRANCHÉE, volontairement : cette table ne reçoit PAS de `workspace_id`
// dans le lot de fondation, et ses trois filles (profil_fiscal, historique_amorcage, rfr_foyer) en
// héritent donc aussi le statut non tranché. Motif : deux textes du dépôt se contredisent.
//   - ADR-054 §Répartition la classe parmi les racines ;
//   - ADR-054 §6 pose que les données PERSONNELLES à un humain ne deviennent jamais un actif du
//     workspace, et §5 pose que l'accès est BINAIRE (être membre d'un workspace donne accès à tout
//     le workspace). Or ce dossier porte la situation fiscale personnelle du conseiller (régime
//     micro-BNC, TVA, revenu fiscal de référence du FOYER) : la rattacher au workspace l'exposerait
//     intégralement au premier assistant ajouté ;
//   - le commentaire d'origine ci-dessus (ADR-023) anticipait d'ailleurs un rattachement
//     `conseillerId`, pas un rattachement d'organisation.
// Un doute ne doit pas être transformé en modèle permanent, et celui-ci a une conséquence de
// confidentialité réelle. À trancher explicitement (workspace ou identité) avant tout deuxième
// membre — l'ajout de la colonne restera additif dans les deux cas.
export const dossierFiscal = pgTable(
  "dossier_fiscal",
  {
    // `id` reste la PK et garde son type : les trois tables filles la référencent déjà par FK.
    // Le DEFAULT `'default'` a été RETIRÉ (migration 0057) — il rendait toute deuxième identité
    // impossible, puisque la seconde insertion serait entrée en collision de clé primaire.
    // L'identifiant est désormais généré par le repository, jamais par la base.
    id: text("id").primaryKey(),
    // FISCAL_IDENTITY_OWNERSHIP_V1 (ADR-054 §6 bis, tranché le 2026-09-08) — appartenance par
    // IDENTITÉ. Ce n'est PAS la clé primaire, contrairement à `connexions_google` : celle-là
    // n'avait aucune table fille, celle-ci en a trois. ADR-023 §1 avait prévu exactement cette
    // forme — « le jour où un rattachement conseiller → dossier fiscal devient nécessaire, il
    // s'ajoute comme une colonne sur `dossier_fiscal` SEULE ».
    //
    // Aucune FK vers `workspace_membres` : `identite_sub` n'y est pas unique (PK composite avec le
    // workspace), et surtout une FK y rattacherait un fait PERSONNEL à une APPARTENANCE — ce que
    // le §6 bis refuse précisément.
    identiteSub: text("identite_sub").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Une personne, un dossier. C'est cette contrainte qui remplace l'ancien singleton d'instance.
    unique("dossier_fiscal_identite_sub_unique").on(table.identiteSub),
  ]
);

// Profil fiscal du conseiller (ADR-023) : instantané complet historisé, jamais un historique
// champ par champ. Les paramètres sont interdépendants (l'option débits n'a de sens qu'avec un
// régime TVA donné) — un instantané garantit qu'à toute date lue, la combinaison reste cohérente.
// Append-only : une correction, même rétroactive, s'écrit toujours comme une nouvelle ligne,
// jamais une édition en place.
//
// Résolution "profil à la date D" (chargerProfilFiscalADate) : la ligne la plus récente dont
// date_debut_validite <= D. Aucune contrainte n'impose date_debut_validite postérieure à la
// dernière ligne existante — Atlas doit permettre de renseigner rétroactivement un changement de
// situation découvert après coup. En cas d'égalité exacte de date_debut_validite entre plusieurs
// lignes du même dossier (une correction saisie le même jour métier qu'un instantané déjà
// existant), la ligne la plus récemment créée (cree_le) fait foi pour la lecture — aucune ligne
// n'est jamais supprimée, seul l'ordre de résolution départage l'égalité.
//
// regime_comptable concerne exclusivement la lecture des recettes BNC (pertinent seulement si
// regime_fiscal = 'declaration_controlee' ; le micro-BNC est en comptabilité de caisse par
// construction légale). Il n'intervient dans aucune détermination du CA de référence TVA — cette
// dernière dépend de regime_tva et de option_debits, jamais de regime_comptable (voir ADR-023).
//
// 'inconnu' est une vraie valeur stockée, distincte de l'absence de ligne (ADR-009 : NULL
// différent de false, généralisé ici à "non renseigné"). Absence de ligne = jamais interrogé ;
// 'inconnu' = interrogé, réponse "je ne sais pas" — Atlas n'en déduit jamais un régime par défaut.
// Les CHECK ci-dessous valident uniquement le vocabulaire de chaque colonne ; les règles croisées
// (regime_comptable pertinent seulement en déclaration contrôlée, option_debits pertinent
// seulement hors franchise, cohérence acre_date_debut/acre_date_fin avec acre_actif) sont
// entièrement portées par la Server Action (src/actions/profilFiscal.ts), même séparation que
// motif_perte/motif_annulation.
export const profilFiscal = pgTable(
  "profil_fiscal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dossierFiscalId: text("dossier_fiscal_id")
      .notNull()
      .references(() => dossierFiscal.id, { onDelete: "cascade" }),
    dateDebutValidite: date("date_debut_validite").notNull(),
    natureActivite: text("nature_activite").notNull().default("agent_commercial_immobilier"),
    dateDebutActivite: date("date_debut_activite").notNull(),
    regimeFiscal: text("regime_fiscal").notNull(),
    regimeComptable: text("regime_comptable"),
    regimeTva: text("regime_tva").notNull(),
    optionDebits: boolean("option_debits"),
    periodiciteUrssaf: text("periodicite_urssaf").notNull(),
    optionVersementLiberatoire: boolean("option_versement_liberatoire"),
    acreActif: boolean("acre_actif"),
    acreDateDebut: date("acre_date_debut"),
    acreDateFin: date("acre_date_fin"),
    affiliationRetraite: text("affiliation_retraite").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "profil_fiscal_nature_activite_check",
      sql`${table.natureActivite} IN ('agent_commercial_immobilier')`
    ),
    check(
      "profil_fiscal_regime_fiscal_check",
      sql`${table.regimeFiscal} IN ('micro_bnc','declaration_controlee','inconnu')`
    ),
    check(
      "profil_fiscal_regime_comptable_check",
      sql`${table.regimeComptable} IS NULL OR ${table.regimeComptable} IN ('caisse','engagement','inconnu')`
    ),
    check(
      "profil_fiscal_regime_tva_check",
      sql`${table.regimeTva} IN ('franchise','redevable_reel_simplifie','redevable_reel_normal','inconnu')`
    ),
    check(
      "profil_fiscal_periodicite_urssaf_check",
      sql`${table.periodiciteUrssaf} IN ('mensuelle','trimestrielle','inconnu')`
    ),
    check(
      "profil_fiscal_affiliation_retraite_check",
      sql`${table.affiliationRetraite} IN ('ssi_regime_general','cipav','inconnu')`
    ),
  ]
);

// Agrégat annuel d'amorçage (ADR-023, point 2/3) : recettes encaissées avant l'usage d'Atlas.
// Corrigible (upsert par (dossier_fiscal_id, annee)) — contrairement à profil_fiscal, ce n'est pas
// un fait historisé mais une estimation d'amorçage.
//
// date_fin_couverture porte l'invariant anti-double-comptage : montant_encaisse_centimes ne
// couvre que les encaissements jusqu'à cette date incluse. Tout fait Atlas utilisé en complément
// (remuneration.dateEncaissementReelle) doit être strictement postérieur à date_fin_couverture —
// jamais additionné à l'aveugle. Pour une année révolue avant l'usage d'Atlas, la Server Action
// pose automatiquement date_fin_couverture au 31 décembre de l'année (couverture totale, aucun
// fait Atlas ne peut de toute façon exister avant qu'Atlas n'existe) ; seule l'année en cours au
// moment de la saisie expose réellement le champ à l'utilisateur.
//
// Absence de ligne pour une année = couverture antérieure inconnue, jamais assimilée à un CA de 0
// (point 3) : si Atlas ne possède que les encaissements depuis septembre, la somme de ces
// encaissements ne doit jamais être présentée comme le CA annuel complet sans confirmation
// explicite de la période janvier-août. Une ligne avec montant_encaisse_centimes = 0 est un zéro
// confirmé explicitement par le conseiller, distinct de cette absence. Voir
// historiqueAmorcageRepository.chargerCouvertureAnnee pour le contrat de lecture correspondant
// (préparé ici pour le futur résolveur d'ADR-024).
export const historiqueAmorcage = pgTable(
  "historique_amorcage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dossierFiscalId: text("dossier_fiscal_id")
      .notNull()
      .references(() => dossierFiscal.id, { onDelete: "cascade" }),
    annee: integer("annee").notNull(),
    montantEncaisseCentimes: integer("montant_encaisse_centimes").notNull(),
    dateFinCouverture: date("date_fin_couverture").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }),
  },
  (table) => [
    unique("historique_amorcage_dossier_annee_unique").on(table.dossierFiscalId, table.annee),
    check("historique_amorcage_montant_positif_check", sql`${table.montantEncaisseCentimes} >= 0`),
    check(
      "historique_amorcage_date_fin_couverture_annee_check",
      sql`extract(year from ${table.dateFinCouverture}) = ${table.annee}`
    ),
  ]
);

// RFR du foyer par année (ADR-023, point 3) : entièrement séparé de historique_amorcage — le RFR
// est une donnée du foyer fiscal, pas de l'activité, et ne sert qu'au contrôle optionnel
// d'éligibilité au versement libératoire. Table entièrement optionnelle : zéro ligne n'empêche
// jamais profil_fiscal.optionVersementLiberatoire = true — un conseiller peut avoir activé le VFL
// sans vouloir qu'Atlas surveille sa future éligibilité.
//
// nombre_parts_centiemes : entier exact (1,5 part = 150), jamais un flottant — voir
// remuneration.montantRemunerationConseillerCentimes pour le même principe appliqué à l'argent.
// Le rapport RFR/part utilisé pour comparer au seuil légal est dérivé au moment du calcul (futur
// ADR-024), jamais saisi ni stocké : l'utilisateur donne le RFR du foyer et le nombre de parts
// tels quels, Atlas divise.
export const rfrFoyer = pgTable(
  "rfr_foyer",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dossierFiscalId: text("dossier_fiscal_id")
      .notNull()
      .references(() => dossierFiscal.id, { onDelete: "cascade" }),
    anneeRfr: integer("annee_rfr").notNull(),
    rfrFoyerCentimes: integer("rfr_foyer_centimes").notNull(),
    nombrePartsCentiemes: integer("nombre_parts_centiemes").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }),
  },
  (table) => [
    unique("rfr_foyer_dossier_annee_unique").on(table.dossierFiscalId, table.anneeRfr),
    check("rfr_foyer_montant_positif_check", sql`${table.rfrFoyerCentimes} >= 0`),
    check("rfr_foyer_parts_positif_check", sql`${table.nombrePartsCentiemes} > 0`),
  ]
);

// Référentiel légal (ADR-023, point 4) : uniquement des paramètres légaux datés (taux, seuils,
// abattements, durées) — jamais un algorithme. Les mécanismes (deux années consécutives
// micro-BNC, prorata temporis, franchissement de seuil TVA, barème ACRE) vivent en code, versionnés
// et testés séparément, chacun documentant en commentaire les `code` ci-dessous qu'il consomme.
// Aucun taux légal ne doit exister ailleurs que dans cette table.
//
// Aucune donnée monétaire ou fiscale en flottant (point 4) : valeur est un entier exact, dont
// l'unité fixe la représentation — 'centimes' pour un montant, 'points_base' pour un taux
// (25,6 % = 2560 points de base, 1 % = 100 points de base), 'jours' pour une durée. Jamais de
// conversion flottante côté JS.
//
// Convention temporelle (point 5) : intervalle semi-ouvert [date_debut_validite,
// date_fin_validite[ — date_fin_validite exclue (la règle cesse de s'appliquer exactement ce
// jour-là), NULL = pas de fin connue. Pour un même (code, categorie_activite), deux règles ne
// doivent jamais se chevaucher : la validation est portée par
// referentielFiscalRepository.insererRegleFiscale (pas de CHECK SQL inter-lignes), appelée par le
// seul chemin d'écriture existant (script/seed) — aucune Server Action utilisateur n'écrit dans ce
// référentiel.
//
// statut_verification trace le niveau de confiance établi lors de l'audit source par source :
// 'verifie_direct' (lecture directe du texte officiel), 'recoupement' (plusieurs sources
// secondaires convergentes, non lu directement), 'a_confirmer' (source encore incertaine ou
// divergente). Une règle != 'verifie_direct' ne doit jamais alimenter un résultat présenté comme
// officiel (appliqué par le futur moteur de calcul, ADR-024) — le champ est toujours retourné par
// resoudreRegle, jamais masqué.
export const regleFiscale = pgTable(
  "regle_fiscale",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    categorieActivite: text("categorie_activite").notNull(),
    valeur: integer("valeur").notNull(),
    unite: text("unite").notNull(),
    dateDebutValidite: date("date_debut_validite").notNull(),
    dateFinValidite: date("date_fin_validite"),
    sourceLibelle: text("source_libelle").notNull(),
    sourceUrl: text("source_url").notNull(),
    datePublicationSource: date("date_publication_source"),
    statutVerification: text("statut_verification").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("regle_fiscale_code_categorie_debut_unique").on(
      table.code,
      table.categorieActivite,
      table.dateDebutValidite
    ),
    check("regle_fiscale_unite_check", sql`${table.unite} IN ('centimes','points_base','jours')`),
    check(
      "regle_fiscale_statut_verification_check",
      sql`${table.statutVerification} IN ('verifie_direct','recoupement','a_confirmer')`
    ),
    check(
      "regle_fiscale_periode_check",
      sql`${table.dateFinValidite} IS NULL OR ${table.dateFinValidite} > ${table.dateDebutValidite}`
    ),
  ]
);

// Rémunération du conseiller sur un compromis (ADR-021), 1:1 strict — compromisId UNIQUE, une seule
// ligne pour toute la durée de vie d'un compromis, jamais de paiement partiel/plusieurs versements
// en V1 (une future table encaissements introduirait cela sans rupture). ON DELETE CASCADE comme
// compromis.bienId/acquereurId : aucune suppression de compromis n'existe dans le codebase, mais une
// ligne remuneration n'a aucun sens indépendamment de son compromis.
// Montants en CENTIMES entiers (jamais un flottant) — contrairement à compromis.prixConvenu/
// offres.montant qui sont des euros entiers : première donnée financière précise d'Atlas, divergence
// assumée. montantRemunerationConseillerCentimes NOT NULL (aucune ligne vide : si le montant n'est
// pas connu, aucune ligne n'est créée) ; montantHonorairesTotalCentimes nullable. Aucune relation
// automatique entre les deux colonnes, aucun taux implicite — seuls des montants saisis font foi.
// Pas de statut stocké : l'état prévisionnelle/associée à une vente finalisée/encaissée se déduit à
// la lecture de compromis.statut + dateEncaissementReelle (voir src/types/remuneration.ts), jamais
// une colonne dupliquée. dateEncaissementPrevue (saisie) et dateEncaissementReelle (constatée, posée
// uniquement par la transition d'encaissement dédiée, jamais à la création) suivent la même
// distinction prévue/constatée que compromis.dateActe/dateActeReelle (ADR-017). Une fois
// dateEncaissementReelle posée, la ligne est figée : plus aucune correction depuis ce chemin (une
// correction tardive relèverait de la future passe encaissements/régularisations).
// Archivage du bien/acquéreur : ne bloque jamais la correction/l'encaissement d'une rémunération sur
// un compromis déjà 'realise' (seuls les nouveaux engagements prévisionnels sur un compromis encore
// 'en_cours' sont bloqués côté Server Action) — le règlement financier d'une vente déjà conclue ne
// s'arrête pas à l'archivage du dossier commercial (voir src/actions/remuneration.ts).
// Opportunité de prise de mandat vendeur (ADR-027), en amont du cycle déjà modélisé par `biens`.
// Représente en V1 une OPPORTUNITÉ avec un contact vendeur principal — jamais une personne
// physique générique découplée de l'opportunité (un seul contact par opportunité, une seule
// opportunité par bien potentiel : voir l'unicité sur bienId ci-dessous). Plusieurs propriétaires
// sur un même bien, ou un même propriétaire avec plusieurs biens, nécessiteront une séparation
// contact <-> opportunité dans une passe ultérieure, non construite ici.
//
// Statut jamais stocké : dérivé à la lecture des jalons ci-dessous, même principe que
// biens.offreEnCoursLe/compromisSigneLe (ADR-014) — voir deriverStatutProspectVendeur,
// src/types/prospectVendeur.ts. rdvEstimationPrevuLe (planifié) et rdvEstimationRealiseLe (tenu)
// sont deux colonnes distinctes : seule la seconde fait avancer le statut, un rendez-vous
// planifié dans le futur n'est jamais un jalon commercial franchi. Les deux portent l'heure
// (timestamptz), utile aux futurs agenda/rappels/automatisations (ADR-028+).
//
// nom NOT NULL / prenom nullable : un lead peut n'être connu que par son nom, ou correspondre plus
// tard à une SCI/indivision/succession — ADR-027 ne construit pas de modèle personne
// physique/personne morale, cette seule nullabilité documente la limite. email/telephone tous
// deux nullables, sans invariant croisé : un lead de prospection terrain peut être enregistré
// avant même d'avoir une coordonnée de contact directe, Atlas n'invente jamais une donnée
// manquante ni ne bloque la création pour ce motif.
//
// adresseBienPotentiel (précise) et secteurBienPotentiel (description approximative, "quartier
// centre-ville") sont deux champs distincts, jamais confondus : seul adresseBienPotentiel peut
// préremplir biens.adresse à la conversion (voir signerMandatProspectVendeur,
// prospectVendeurRepository.ts) — un secteur flou ne devient jamais une adresse.
//
// dernierContactLe : mis à jour uniquement par une vraie interaction (ajouterNoteProspectVendeur
// pour un type != 'note_interne', ou marquerRdvEstimationRealise) — jamais par un simple jalon de
// pipeline (qualifieLe/estimationProposeeLe/mandatProposeLe/mandatSigneLe), indispensable pour que
// de futures règles déterministes de relance (ADR-028+) mesurent un vrai silence vendeur.
//
// prochaineAction/prochaineActionLe (champs simples, ADR-027 point 7) ont été retirés par ADR-028 :
// le rattachement propre bien/acquéreur/prospect vendeur des tâches est désormais porté par la
// table `taches` (prospectVendeurId). Migration immédiate lors de l'introduction de `taches`,
// aucune période de compatibilité, aucun champ de repli conservé ici.
//
// archiveLe (ADR-012) distinct de motifPerte/datePerte : perdu est un résultat commercial (entre
// dans les statistiques de conversion), archiveLe est une gestion administrative de la fiche
// (doublon, erreur de saisie) — jamais l'un pour l'autre. bienId : vraie FK (ADR-010, l'entité en
// amont est garantie réelle au moment où elle est posée), UNIQUE — une opportunité par bien, et un
// bien ne peut être le résultat que d'une seule conversion.
export const prospectsVendeurs = pgTable(
  "prospects_vendeurs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // ADR-055 — PONT vers l'identité canonique, volontairement NULLABLE et sans backfill.
    // Direction ancien -> nouveau (ADR-055, Stratégie de migration, étape 2) : cette ligne reste la
    // source de vérité de son workflow, elle pointe simplement vers la personne qu'elle décrit.
    // NULL n'est pas une anomalie : c'est l'état de TOUTES les lignes historiques. Un backfill
    // « 1 ligne = 1 contact » créerait des doublons structurels (le même humain vendeur puis
    // acquéreur donnerait deux contacts), et un rapprochement automatique sur email/téléphone
    // fusionnerait à tort deux personnes mal saisies — ADR-055 §H interdit toute fusion silencieuse.
    // Le rattachement des lignes historiques sera un geste explicite, dans son propre lot.
    // Pas de CASCADE : aucun contact n'est jamais supprimé, NO ACTION (défaut Drizzle) suffit —
    // même choix que `evenements_metier.compromis_id`.
    contactId: uuid("contact_id").references(() => contacts.id),
    // ADR-055 §B — PONT vers le projet canonique, volontairement NULLABLE et sans backfill, pendant
    // vendeur de `acquereurs.projet_acquereur_id`. Cette ligne reste la source de vérité du pipeline
    // vendeur, de la signature de mandat et des tâches ; elle pointe simplement vers le projet
    // qu'elle décrit. NULL est l'état de TOUTES les lignes antérieures : un prospect historique peut
    // être un lead mort, un doublon, ou l'un de plusieurs prospects décrivant le MÊME projet à deux
    // propriétaires — en faire mécaniquement un projet distinct fabriquerait des faits.
    projetVendeurId: uuid("projet_vendeur_id").references(() => projetsVendeur.id),
    nom: text("nom").notNull(),
    prenom: text("prenom"),
    email: text("email"),
    telephone: text("telephone"),
    origineLead: text("origine_lead"),
    origineLeadDetail: text("origine_lead_detail"),
    adresseBienPotentiel: text("adresse_bien_potentiel"),
    secteurBienPotentiel: text("secteur_bien_potentiel"),
    ville: text("ville"),
    codePostal: text("code_postal"),
    typeBien: text("type_bien"),
    qualifieLe: timestamp("qualifie_le", { withTimezone: true }),
    estimationProposeeCentimes: integer("estimation_proposee_centimes"),
    estimationProposeeLe: date("estimation_proposee_le"),
    rdvEstimationPrevuLe: timestamp("rdv_estimation_prevu_le", { withTimezone: true }),
    rdvEstimationRealiseLe: timestamp("rdv_estimation_realise_le", { withTimezone: true }),
    mandatProposeLe: timestamp("mandat_propose_le", { withTimezone: true }),
    mandatSigneLe: timestamp("mandat_signe_le", { withTimezone: true }),
    bienId: uuid("bien_id").references(() => biens.id).unique(),
    motifPerte: text("motif_perte"),
    datePerte: date("date_perte"),
    dernierContactLe: timestamp("dernier_contact_le", { withTimezone: true }),
    archiveLe: timestamp("archive_le", { withTimezone: true }),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "prospects_vendeurs_estimation_positive_check",
      sql`${table.estimationProposeeCentimes} IS NULL OR ${table.estimationProposeeCentimes} > 0`
    ),
    check(
      "prospects_vendeurs_origine_lead_check",
      sql`${table.origineLead} IS NULL OR ${table.origineLead} IN ('recommandation','ancien_client','site_web','reseaux_sociaux','prospection_terrain','panneau','salon_evenement','apport_affaire','autre')`
    ),
    check(
      "prospects_vendeurs_type_bien_check",
      sql`${table.typeBien} IS NULL OR ${table.typeBien} IN ('appartement','maison','studio','loft','local_commercial')`
    ),
    check(
      "prospects_vendeurs_motif_perte_check",
      sql`${table.motifPerte} IS NULL OR ${table.motifPerte} IN ('projet_abandonne','choix_agence_concurrente','desaccord_estimation','injoignable','bien_vendu_autrement','delai_calendrier','autre')`
    ),
  ]
);

// Notes append-only sur un prospect vendeur (ADR-027), même patron que notes_bien (ADR-011) : FK
// réelle, aucun modifieLe, aucun UPDATE jamais émis. `type` distingue une vraie interaction vendeur
// d'une remarque interne — seules les valeurs != 'note_interne' font avancer
// prospectsVendeurs.dernierContactLe (voir noteProspectVendeurRepository.ajouterNoteProspectVendeur).
export const notesProspectVendeur = pgTable(
  "notes_prospect_vendeur",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    prospectVendeurId: uuid("prospect_vendeur_id")
      .notNull()
      .references(() => prospectsVendeurs.id, { onDelete: "cascade" }),
    type: text("type").notNull().default("note_interne"),
    contenu: text("contenu").notNull(),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "notes_prospect_vendeur_type_check",
      sql`${table.type} IN ('appel','email','sms','rendez_vous','autre_interaction','note_interne')`
    ),
  ]
);

export const remuneration = pgTable(
  "remuneration",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    compromisId: uuid("compromis_id")
      .notNull()
      .references(() => compromis.id, { onDelete: "cascade" })
      .unique(),
    // FISCAL_IDENTITY_OWNERSHIP_V1 — QUI perçoit ces honoraires. Jusqu'ici `remuneration` portait
    // un montant « du conseiller » sans jamais dire LEQUEL : aucune colonne du schéma ne reliait un
    // encaissement à une personne, et l'assiette fiscale agrégeait donc l'argent de tout le monde.
    //
    // C'est un FAIT MÉTIER (le bénéficiaire des honoraires), pas une trace d'audit : à ne pas
    // confondre avec la colonne d'auteur qu'ADR-054 laisse en question ouverte n°3. Le workspace ne
    // pouvait pas tenir ce rôle — un workspace peut légitimement compter plusieurs membres (PK
    // composite de `workspace_membres`), et « les honoraires du périmètre » ne sont pas « les
    // honoraires de Steven ».
    //
    // Aucune FK, même raison que `dossier_fiscal.identite_sub` ci-dessus.
    beneficiaireIdentiteSub: text("beneficiaire_identite_sub").notNull(),
    montantHonorairesTotalCentimes: integer("montant_honoraires_total_centimes"),
    montantRemunerationConseillerCentimes: integer("montant_remuneration_conseiller_centimes").notNull(),
    dateEncaissementPrevue: date("date_encaissement_prevue"),
    dateEncaissementReelle: date("date_encaissement_reelle"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    modifieLe: timestamp("modifie_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "remuneration_montant_conseiller_positif_check",
      sql`${table.montantRemunerationConseillerCentimes} > 0`
    ),
    check(
      "remuneration_montant_honoraires_positif_check",
      sql`${table.montantHonorairesTotalCentimes} IS NULL OR ${table.montantHonorairesTotalCentimes} > 0`
    ),
  ]
);

// Tâches métier réelles (ADR-028, remplace l'ancienne table `actions` — jamais une compatibilité
// double-écriture, migration immédiate). Cibles dédiées, jamais un couple objetType/objetId
// polymorphe sans FK : l'intégrité référentielle prime sur la généricité — sept FK nullables, une
// par domaine réellement supporté aujourd'hui. Toutes ON DELETE CASCADE : aucune suppression
// n'existe pour aucune de ces sept entités dans le codebase, mais une tâche n'a aucun sens
// indépendamment de sa cible si celle-ci venait à disparaître (même rationale que
// compromis.bienId/remuneration.compromisId). Une tâche sans rattachement (tâche générale) reste
// explicitement autorisée : la contrainte ci-dessous impose "au plus une", jamais "exactement une".
// Au niveau TypeScript/UI, `CibleTache` (src/types/tache.ts) expose une union {type,id} dérivée de
// ces sept colonnes pour conserver une API générique sans renoncer à l'intégrité en base.
//
// statut jamais stocké : dérivé de termineeLe/annuleeLe à la lecture (deriverStatutTache,
// src/types/tache.ts), même principe que biens.offreEnCoursLe/compromisSigneLe (ADR-014). Les deux
// colonnes sont mutuellement exclusives par construction applicative (jamais une contrainte SQL,
// portée par la Server Action — même séparation qu'offres.statut/compromis.statut).
//
// origine ('manuelle'/'automatique') + origineCode (identifiant machine STABLE destiné à de
// futures règles automatiques — jamais du texte d'affichage, contrairement à `contexte`) préparent
// une génération automatique de tâches (relances, ADR-029+) sans en implémenter la moindre règle
// ici : aucune tâche 'automatique' n'est créée par le code actuel. Une future passe
// d'automatisation devra traiter l'idempotence/déduplication des tâches qu'elle génère (ne pas
// recréer une relance déjà ouverte pour la même cause) — non implémenté ici puisqu'aucune règle
// automatique n'existe encore : `origineCode` est le champ prévu pour cela le moment venu, pas un
// mécanisme construit par avance.
// ADR-055 §G — INTERACTION : un échange humain avec une personne. C'est le VIDE réel du schéma —
// il n'existe aujourd'hui AUCUNE table d'interaction côté contact/acquéreur — et non une
// généralisation de ce qui existe déjà.
//
// CE QU'ELLE N'EST PAS, et pourquoi aucune table n'est fusionnée ici (ADR-055 §G, point 1) :
//   - `comptes_rendus_visite` : `interet` est un vocabulaire CONTRÔLÉ lu par des moteurs
//     (`opportunites/regles.ts`) — un enregistrement métier structuré, pas un « payload » ;
//   - `notes_prospect_vendeur` : son `type` conditionne l'avancement de `dernier_contact_le`
//     (ADR-027 §4). Une note vendeur A déjà un foyer ; la recopier ici créerait le doublon que le
//     futur connecteur Gmail rendrait indémêlable ;
//   - `envois_email` : audit TECHNIQUE (ADR-031-bis), avec clé d'idempotence, état `incertain` et
//     un simple hash du contenu — « jamais un fait CRM », et sans contact à référencer ;
//   - `evenements_metier` : un fait DÉTERMINISTE du domaine (« mandat signé »), pas un échange ;
//   - `taches` : une intention FUTURE, pas quelque chose qui a eu lieu.
// La vue unifiée d'un contact restera DÉRIVÉE À LA LECTURE, sur le patron déjà en production
// (`memoireAcquereur.ts`) — jamais une table matérialisée.
//
// FEUILLE de `contacts` : `contact_id` NOT NULL, donc aucun `workspace_id` dupliqué (ADR-054 §7).
// Le contact est OBLIGATOIRE et ce n'est pas une commodité : une interaction sans personne ne
// décrit aucune relation. Une note libre sur un bien sans interlocuteur est une `notes_bien`, qui
// existe déjà.
//
// CONTEXTE : cibles dédiées + `CHECK` « AU PLUS une », patron `taches`/`evenements_metier` — jamais
// un couple polymorphe {contexte_type, contexte_id}, qui remplacerait l'intégrité référentielle par
// une convention. « Au plus » et non « exactement » : un appel de courtoisie sans dossier reste un
// fait relationnel valide.
//
// TROIS cibles, là où ADR-055 §G en énumère six (visite, offre, mandat en plus). C'est un écart
// assumé : ce sont les trois contextes dans lesquels un échange se situe réellement aujourd'hui, et
// une visite, une offre ou un mandat se rejoignent de toute façon depuis leur bien ou leur projet.
// Les ajouter est une migration additive (colonne + `CHECK` redéfini) le jour où un appelant les
// distingue ; les poser maintenant ferait trois colonnes que personne n'écrirait.
//
// AUCUN IDENTIFIANT FOURNISSEUR (ADR-056) : ni `gmail_message_id`, ni `calendar_event_id`, ni
// `playiad_id`. Aucun payload brut non plus : le Core stocke du texte, jamais du JSON Google.
export const interactions = pgTable(
  "interactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Pas de CASCADE : aucun contact n'est jamais supprimé (ADR-012), et effacer silencieusement
    // l'historique relationnel d'une personne serait une perte de faits.
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    type: text("type").notNull(),
    // NULLABLE, et c'est une décision : `entrant`/`sortant`/`interne` décrivent honnêtement un
    // appel, un email, un SMS, un message ou une note — mais AUCUN des trois ne décrit un
    // rendez-vous, qui n'est ni reçu, ni émis, ni interne à l'agence. Un NOT NULL forcerait donc
    // une valeur inventée dans un cas réel. ADR-055 §G le liste sans `?` ; l'écart est délibéré.
    sens: text("sens"),
    // DATE MÉTIER du fait — quand l'échange a EU LIEU. Jamais la date d'insertion : un import
    // futur enregistrera des échanges vieux de six mois, et les dater d'aujourd'hui inventerait
    // une chronologie. Distincte de `cree_le`, qui dit quand DOMIORA l'a su.
    survenuLe: timestamp("survenu_le", { withTimezone: true }).notNull(),
    // Texte libre, JAMAIS lu par un moteur de règles (ADR-008). Nullable : un appel dont on ne
    // retient que la date et le sens reste un fait relationnel complet.
    contenu: text("contenu"),
    // CONTEXTE optionnel. Pas de CASCADE vers les projets : une interaction reste un fait même si
    // le dossier qui l'entourait est réorganisé. `biens` n'est jamais supprimé (ADR-012).
    projetAcquereurId: uuid("projet_acquereur_id").references(() => projetsAcquereur.id),
    projetVendeurId: uuid("projet_vendeur_id").references(() => projetsVendeur.id),
    bienId: uuid("bien_id").references(() => biens.id),
    // SELLER_FEEDBACK_INTERACTION_V1 (ADR-063) — 4e contexte possible, mutuellement exclusif avec
    // les trois ci-dessus. SET NULL (comme `bienId`/`projetVendeurId` ci-dessus n'ont pas de CASCADE
    // non plus, et pour la même raison qu'eux implicitement) : l'échange reste un fait même si la
    // Visite qui l'entourait venait à disparaître (jamais en production, ADR-012, mais les fixtures
    // de test suppriment).
    visiteId: uuid("visite_id").references(() => visites.id, { onDelete: "set null" }),
    // NATURE MÉTIER, distincte du CANAL (`type` ci-dessus) — un même fait ("retour vendeur fait")
    // peut survenir par appel, email ou SMS ; le canal ne dit jamais QUEL fait a eu lieu. Nullable :
    // la grande majorité des interactions n'affirment aucun fait métier durable au-delà de
    // l'échange lui-même. Jamais déduit du texte de `contenu` (ADR-008).
    natureMetier: text("nature_metier"),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Vocabulaire fermé d'ADR-055 §G. N'y figurent NI `visite`, NI `mandat_signe`, NI
    // `offre_acceptee` : ces concepts sont déjà des objets métier, et les renommer en interactions
    // en ferait deux vérités. Une visite POURRA produire une interaction ; elle n'en devient pas
    // une par changement de nom.
    check("interactions_type_check", sql`${table.type} IN ('appel','email','sms','rendez_vous','message','note')`),
    check("interactions_sens_check", sql`${table.sens} IS NULL OR ${table.sens} IN ('entrant','sortant','interne')`),
    check(
      "interactions_nature_metier_check",
      sql`${table.natureMetier} IS NULL OR ${table.natureMetier} IN ('retour_vendeur_post_visite')`
    ),
    // AU PLUS une cible — somme d'indicatrices, comme `taches_une_seule_cible_check`.
    check(
      "interactions_un_seul_contexte_check",
      sql`(
        (case when ${table.projetAcquereurId} is not null then 1 else 0 end) +
        (case when ${table.projetVendeurId} is not null then 1 else 0 end) +
        (case when ${table.bienId} is not null then 1 else 0 end) +
        (case when ${table.visiteId} is not null then 1 else 0 end)
      ) <= 1`
    ),
    // SELLER_FEEDBACK_INTERACTION_V1 — protège l'ACTION INITIALE (§9/§10 du brief) contre un double
    // submit : au plus une interaction "officielle" (nature_metier = retour_vendeur_post_visite) par
    // (visite, destinataire). N'empêche jamais un échange manuel ULTÉRIEUR légitime sur la même
    // Visite/le même contact — celui-là n'a simplement pas cette nature marquée (§10/§37).
    uniqueIndex("interactions_visite_retour_vendeur_unique")
      .on(table.visiteId, table.contactId)
      .where(sql`${table.natureMetier} = 'retour_vendeur_post_visite'`),
  ]
);

// ADR-056 §2 — RÉFÉRENCE EXTERNE : « telle entité DOMIORA correspond à telle entité chez tel
// fournisseur ». C'est une ASSERTION d'identité faite par un connecteur, jamais une hypothèse.
//
// POURQUOI PAS `memoire_contextuelle` (ADR-056 §2, décision explicite) : cette table-là porte une
// HYPOTHÈSE produite par un moteur flou — trois scores de confiance, un statut de validation, une
// empreinte de contenu pour l'invalider, et des cibles en texte sans FK. Ici il n'y a rien à
// scorer : un `id` livré par une API est affirmé ou absent. Les fusionner mettrait deux vérités de
// nature différente dans une même table. `memoire_contextuelle` n'est pas touchée.
//
// RACINE (ADR-054 §7, et ADR-056 « Modèle de données » l'écrit explicitement) : `workspace_id` NOT
// NULL. Ce n'est pas une commodité pour l'unicité — deux workspaces peuvent légitimement recevoir
// le MÊME `id_externe` du MÊME fournisseur sans que ce soit une collision, parce qu'ils parlent à
// deux comptes différents. Sans `workspace_id` dans la clé, l'un écraserait l'autre.
//
// CIBLES DÉDIÉES + `CHECK` « exactement une », et non le couple `type_entite_canonique` +
// `id_entite_canonique` que le croquis d'ADR-056 §2 esquisse : ce couple ne peut porter AUCUNE clé
// étrangère, alors que la même ADR exige « FK réelle vers une entité canonique » (§2, tableau
// comparatif). Un id canonique qui ne désigne rien passerait sans bruit, et c'est exactement ce que
// `taches`, `evenements_metier`, `parties_projet` et `interactions` refusent déjà. L'écart de forme
// sert l'invariant que l'ADR énonce.
//
// N:1 (ADR-056 §3) : une entité canonique peut porter PLUSIEURS références — un contact reçu de
// Playiad, d'un CRM tiers et de Google est trois faits vrais simultanément. L'inverse est interdit
// par le `UNIQUE` : une identité externe ne désigne qu'une entité canonique.
//
// RÉSOUDRE UNE IDENTITÉ N'EST PAS DÉDUPLIQUER (ADR-056 §3, ADR-055 §H). Rattacher deux références
// au même contact est une ASSERTION, jamais une déduction sur l'email ou le téléphone.
export const referencesExternes = pgTable(
  "references_externes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // CLÉ TECHNIQUE stable, jamais un libellé affichable : elle vivra dans des clés d'unicité et
    // des logs pendant des années, et un renommage marketing ne doit pas casser des identités.
    // Aucun vocabulaire fermé : encoder 'playiad'/'hektor'/'apimo' aujourd'hui figerait une liste
    // qu'aucun connecteur ne peut encore justifier. Seule la FORME est contrainte.
    fournisseur: text("fournisseur").notNull(),
    // Vocabulaire DU FOURNISSEUR, jamais réinterprété (ADR-056 §2). Le `buyer` de Playiad n'est pas
    // le `projet_acquereur` de DOMIORA : conserver les deux évite de faire croire à une équivalence
    // que seul l'adaptateur connaît.
    typeEntiteExterne: text("type_entite_externe").notNull(),
    idExterne: text("id_externe").notNull(),
    // Les six entités canoniques qu'un connecteur peut désigner aujourd'hui. `interactions` en fait
    // partie : c'est ainsi qu'un identifiant de message Gmail se rattachera à un échange, SANS
    // ajouter la moindre colonne à `interactions` (ADR-056 §8).
    // Pas de CASCADE : une entité canonique n'est jamais supprimée (ADR-012).
    contactId: uuid("contact_id").references(() => contacts.id),
    projetAcquereurId: uuid("projet_acquereur_id").references(() => projetsAcquereur.id),
    projetVendeurId: uuid("projet_vendeur_id").references(() => projetsVendeur.id),
    bienId: uuid("bien_id").references(() => biens.id),
    mandatId: uuid("mandat_id").references(() => mandats.id),
    interactionId: uuid("interaction_id").references(() => interactions.id),
    // Les deux seules dates utiles : quand cette identité est apparue, et quand elle a été revue
    // pour la dernière fois. La seconde est le seul moyen de savoir qu'une référence est devenue
    // obsolète côté fournisseur. Pas de `cree_le` en plus : ce serait un troisième horodatage
    // toujours égal au premier.
    vuePourLaPremiereFoisLe: timestamp("vue_pour_la_premiere_fois_le", { withTimezone: true })
      .notNull()
      .defaultNow(),
    vuePourLaDerniereFoisLe: timestamp("vue_pour_la_derniere_fois_le", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Clé technique : minuscules, chiffres, tiret bas. Contraint la FORME, jamais le vocabulaire —
    // 'Playiad (réseau)' est refusé, un fournisseur encore inconnu ne l'est pas.
    check("references_externes_fournisseur_check", sql`${table.fournisseur} ~ '^[a-z0-9_]+$'`),
    // EXACTEMENT une entité canonique — jamais zéro (une référence qui ne désigne rien n'est pas
    // une identité), jamais deux (une identité externe ne peut pas être deux choses à la fois).
    check(
      "references_externes_une_seule_cible_check",
      sql`(
        (case when ${table.contactId} is not null then 1 else 0 end) +
        (case when ${table.projetAcquereurId} is not null then 1 else 0 end) +
        (case when ${table.projetVendeurId} is not null then 1 else 0 end) +
        (case when ${table.bienId} is not null then 1 else 0 end) +
        (case when ${table.mandatId} is not null then 1 else 0 end) +
        (case when ${table.interactionId} is not null then 1 else 0 end)
      ) = 1`
    ),
    // ADR-056 invariant 2 : une identité externe désigne AU PLUS une entité canonique, garanti par
    // la base et non par une discipline applicative. Le workspace fait partie de la clé : deux
    // conseillers parlant à deux comptes du même fournisseur ne se marchent pas dessus.
    unique("references_externes_identite_unique").on(
      table.workspaceId,
      table.fournisseur,
      table.typeEntiteExterne,
      table.idExterne
    ),
  ]
);

// ADR-056 §4 — CHAMP VERROUILLÉ : une valeur que DOMIORA sait avoir été VOULUE par un humain, et
// qu'aucune synchronisation ne réécrira. C'est la seule chose qui résout le cas fondateur d'ADR-056
// (450 000 importé, 470 000 corrigé, 450 000 renvoyé au pull suivant).
//
// Provenance HYBRIDE (§4, option C) : ce modèle ne stocke QUE les exceptions. Une provenance
// colonne par colonne créerait un schéma fantôme aussi gros que le schéma réel, à maintenir à
// chaque ajout de colonne, pour zéro connecteur en production.
//
// VERROU PAR (ENTITÉ, CHAMP), et NON par (entité, fournisseur) comme le croquis d'ADR-056 §4 le
// range dans `synchronisations_entite`. Écart délibéré, et il renforce l'invariant 4 : une
// correction humaine est un fait sur LA VALEUR DOMIORA, pas sur la relation avec un fournisseur
// particulier. Verrouiller par fournisseur laisserait un second connecteur écraser la correction
// que le premier respecte — précisément le contraire de ce que le verrou promet.
//
// `synchronisations_entite` (source_de_verite, mode, synchronise_le, dernier_conflit_le) n'est PAS
// créée ici : sans connecteur, aucune de ces quatre colonnes n'aurait d'écrivain. `mode` et
// `source_de_verite` sont d'ailleurs des propriétés DU CONNECTEUR (§6), pas des lignes — elles
// vivent dans le contrat typé, où elles ont un lecteur réel.
//
// Cinq cibles et non six : `interactions` en est absente. Un échange est un fait append-only ;
// aucune synchronisation ne « corrige » un appel qui a eu lieu, il n'y a donc rien à y verrouiller.
export const champsVerrouilles = pgTable(
  "champs_verrouilles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — RACINE, comme `references_externes` (ADR-056, « Modèle de données »).
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    contactId: uuid("contact_id").references(() => contacts.id),
    projetAcquereurId: uuid("projet_acquereur_id").references(() => projetsAcquereur.id),
    projetVendeurId: uuid("projet_vendeur_id").references(() => projetsVendeur.id),
    bienId: uuid("bien_id").references(() => biens.id),
    mandatId: uuid("mandat_id").references(() => mandats.id),
    // Nom d'une propriété CANONIQUE DOMIORA (`budgetMax`), jamais un chemin fournisseur
    // (`playiad.budget`) : le verrou protège le Core, pas une correspondance. Aucun catalogue
    // global de colonnes en base — la liste des champs verrouillables dépend du type d'entité et
    // est validée par le repository, là où le type de l'entité est connu.
    champ: text("champ").notNull(),
    verrouilleLe: timestamp("verrouille_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "champs_verrouilles_une_seule_cible_check",
      sql`(
        (case when ${table.contactId} is not null then 1 else 0 end) +
        (case when ${table.projetAcquereurId} is not null then 1 else 0 end) +
        (case when ${table.projetVendeurId} is not null then 1 else 0 end) +
        (case when ${table.bienId} is not null then 1 else 0 end) +
        (case when ${table.mandatId} is not null then 1 else 0 end)
      ) = 1`
    ),
    // Un verrou par (entité, champ) : verrouiller deux fois le même champ est le même fait, pas
    // deux. Les lignes visant une autre entité ont leur colonne à NULL et ne s'y heurtent pas.
    unique("champs_verrouilles_contact_champ_unique").on(table.contactId, table.champ),
    unique("champs_verrouilles_projet_acquereur_champ_unique").on(table.projetAcquereurId, table.champ),
    unique("champs_verrouilles_projet_vendeur_champ_unique").on(table.projetVendeurId, table.champ),
    unique("champs_verrouilles_bien_champ_unique").on(table.bienId, table.champ),
    unique("champs_verrouilles_mandat_champ_unique").on(table.mandatId, table.champ),
  ]
);

export const taches = pgTable(
  "taches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    titre: text("titre").notNull(),
    contexte: text("contexte"),
    type: text("type").notNull().default("autre"),
    priorite: text("priorite").notNull().default("normale"),
    echeance: date("echeance"),
    origine: text("origine").notNull().default("manuelle"),
    origineCode: text("origine_code"),
    bienId: uuid("bien_id").references(() => biens.id, { onDelete: "cascade" }),
    acquereurId: uuid("acquereur_id").references(() => acquereurs.id, { onDelete: "cascade" }),
    prospectVendeurId: uuid("prospect_vendeur_id").references(() => prospectsVendeurs.id, { onDelete: "cascade" }),
    visiteId: uuid("visite_id").references(() => comptesRendusVisite.id, { onDelete: "cascade" }),
    offreId: uuid("offre_id").references(() => offres.id, { onDelete: "cascade" }),
    compromisId: uuid("compromis_id").references(() => compromis.id, { onDelete: "cascade" }),
    remunerationId: uuid("remuneration_id").references(() => remuneration.id, { onDelete: "cascade" }),
    // VISIT_AUTOMATION_V1 (ADR-063) — cible dédiée vers la Visite CANONIQUE (`visites.id`), distincte
    // de `visiteId` ci-dessus qui référence en réalité `comptes_rendus_visite.id` (nom trompeur
    // hérité, ADR-040, jamais renommé pour ne pas casser les tâches existantes). Les deux colonnes ne
    // sont JAMAIS renseignées ensemble par construction (CHECK « une seule cible » ci-dessous) —
    // aucune tâche ne cible les deux notions à la fois.
    visiteCanoniqueId: uuid("visite_canonique_id").references(() => visites.id, { onDelete: "cascade" }),
    // TASK_CONTACT_TARGET_V1 (ADR-064) — cible dédiée vers l'identité CANONIQUE (ADR-055 §A),
    // neuvième colonne du même patron, jamais un couple polymorphe. Une tâche « envoyer un mail à
    // Jean Dupont » devient ainsi structurée sans qu'aucune personne ne soit devinée depuis le
    // titre ou le contexte libre (ADR-031, correction n°1).
    //
    // SANS `onDelete: "cascade"`, contrairement aux huit cibles au-dessus : `contacts` ne connaît
    // pas la suppression (ADR-059 — une fusion est un MARQUEUR, jamais un DELETE), et les dix
    // autres FK vers `contacts.id` du schéma sont toutes en `no action`. Un `cascade` ici
    // promettrait un effacement en masse pour un geste qui n'existe pas.
    contactId: uuid("contact_id").references(() => contacts.id),
    creeLe: timestamp("cree_le", { withTimezone: true }).notNull().defaultNow(),
    termineeLe: timestamp("terminee_le", { withTimezone: true }),
    annuleeLe: timestamp("annulee_le", { withTimezone: true }),
  },
  (table) => [
    check("taches_type_check", sql`${table.type} IN ('appel','email','message','document','relance','autre')`),
    check("taches_priorite_check", sql`${table.priorite} IN ('haute','normale','basse')`),
    check("taches_origine_check", sql`${table.origine} IN ('manuelle','automatique')`),
    // Au plus une cible : somme des neuf indicatrices de présence <= 1 — jamais "exactement 1"
    // (une tâche générale sans rattachement reste valide), jamais "au moins 1".
    check(
      "taches_une_seule_cible_check",
      sql`(
        (case when ${table.bienId} is not null then 1 else 0 end) +
        (case when ${table.acquereurId} is not null then 1 else 0 end) +
        (case when ${table.prospectVendeurId} is not null then 1 else 0 end) +
        (case when ${table.visiteId} is not null then 1 else 0 end) +
        (case when ${table.offreId} is not null then 1 else 0 end) +
        (case when ${table.compromisId} is not null then 1 else 0 end) +
        (case when ${table.remunerationId} is not null then 1 else 0 end) +
        (case when ${table.visiteCanoniqueId} is not null then 1 else 0 end) +
        (case when ${table.contactId} is not null then 1 else 0 end)
      ) <= 1`
    ),
  ]
);

// Envoi Gmail réel (ADR-031-bis) : audit TECHNIQUE d'une tentative d'envoi, jamais un fait CRM
// (voir notes_prospect_vendeur, ADR-027, pour le fait CRM correspondant, posé séparément
// uniquement après succès confirmé). `id` n'est PAS `defaultRandom()` : fourni par l'appelant
// (généré côté client à l'entrée de l'écran de confirmation) et utilisé comme CLÉ D'IDEMPOTENCE —
// `INSERT ... ON CONFLICT (id) DO NOTHING` empêche tout double envoi sur double clic/retry/replay,
// jamais une fenêtre de temps arbitraire. `contenuHash` (SHA-256 de destinataire+objet+corps) est
// une donnée technique de diagnostic uniquement, jamais utilisée pour bloquer un envoi — le corps
// complet n'est lui-même jamais persisté ici (seule sa mention resterait dans une note ADR-027,
// courte, jamais un copier-coller intégral).
//
// Trois timestamps terminaux mutuellement exclusifs PAR CONSTRUCTION APPLICATIVE (gel concurrent
// via `WHERE ... IS NULL`, même patron que taches.termineeLe/annuleeLe ADR-028), jamais un CHECK
// SQL. `incertainLe` est distinct d'`echoueLe` : posé uniquement quand une rupture réseau/timeout
// survient APRÈS le déclenchement de l'appel Gmail — on ne sait alors PAS si l'email a été
// réellement envoyé, jamais assimilé à un échec net (qui suppose une réponse HTTP effectivement
// reçue de Google). Ni l'un ni l'autre posé = `en_cours` (transitoire, la durée d'une seule
// requête serveur synchrone).
export const envoisEmail = pgTable(
  "envois_email",
  {
    id: uuid("id").primaryKey(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    destinataireEmail: text("destinataire_email").notNull(),
    objet: text("objet").notNull(),
    contenuHash: text("contenu_hash").notNull(),
    fournisseur: text("fournisseur").notNull().default("gmail"),
    bienId: uuid("bien_id").references(() => biens.id, { onDelete: "set null" }),
    tacheId: uuid("tache_id").references(() => taches.id, { onDelete: "set null" }),
    origineIntention: text("origine_intention"),
    gmailMessageId: text("gmail_message_id"),
    demarreLe: timestamp("demarre_le", { withTimezone: true }).notNull().defaultNow(),
    reussiLe: timestamp("reussi_le", { withTimezone: true }),
    echoueLe: timestamp("echoue_le", { withTimezone: true }),
    incertainLe: timestamp("incertain_le", { withTimezone: true }),
    // Court libellé technique catégorisé — jamais un dump brut de l'erreur Google, jamais un
    // token, jamais le corps du message.
    erreurTechnique: text("erreur_technique"),
  },
  (table) => [
    check("envois_email_fournisseur_check", sql`${table.fournisseur} IN ('gmail')`),
    check(
      "envois_email_origine_intention_check",
      sql`${table.origineIntention} IS NULL OR ${table.origineIntention} IN (
        'relance_prospect_vendeur','suivi_rdv_estimation','suivi_acquereur','suivi_visite',
        'demande_document_manquant','relance_piece_a_verifier','message_compromis','message_notaire',
        'retour_vendeur_apres_visite',
        'message_contact'
      )`
    ),
  ]
);

// Fait métier atomique, append-only (ADR-032) : distinct d'une alerte (ADR-026, jamais persistée,
// un jugement dérivé sur l'état courant) et d'une tâche (ADR-028, une action à faire). Un
// événement décrit uniquement "ceci est réellement survenu à cet instant" — jamais une décision
// ni une action. Cible dédiée par colonne FK (même discipline que `taches`, ADR-028) : jamais un
// couple `objetType`/`objetId` polymorphe. Contrairement à `taches` (`<= 1`, cible optionnelle),
// ici EXACTEMENT une colonne est renseignée : un événement a toujours une source.
//
// Aucun `onDelete` sur les FK vers les entités source (ni CASCADE ni SET NULL) — même précédent
// que `prospectsVendeurs.bienId` : NO ACTION par défaut. Supprimer/archiver une donnée métier ne
// doit jamais effacer silencieusement la trace d'un événement déjà survenu (aucune suppression
// n'existe aujourd'hui pour ces entités de toute façon, ADR-013/027/028).
//
// Index uniques PARTIELS (un par cible) : empêchent qu'un double submit sur la Server Action
// d'origine crée deux lignes représentant le MÊME fait (ex. deux événements `visite_realisee`
// pour le même `compte_rendu_visite_id`) — protection indépendante de
// `executions_automatisation.UNIQUE(regle_code, evenement_id)`, qui protège seulement le rejeu
// d'un événement déjà existant, pas la création du doublon lui-même.
// `ancreCycle` (ADR-033) : NULL pour les quatre types ponctuels d'ADR-032, obligatoire pour
// 'inactivite_prospect_vendeur' — porte la valeur de dernierContactLe (ou creeLe en repli) qui a
// servi de base au calcul du seuil franchi. C'est elle, pas prospectVendeurId seul, qui distingue
// deux cycles de silence successifs pour le même prospect (voir les deux index prospect ci-dessous).
// `bienId`/`acquereurId`/`cycleCompatibilite` (ADR-036) : couple discriminé au même titre que les
// trois colonnes-cible ponctuelles ci-dessus, jamais un couple `{type, id}` générique — réservés au
// seul type 'compatibilite_bien_acquereur_devenue_compatible'. Toujours posés ENSEMBLE (jamais l'un
// sans l'autre, voir le CHECK dédié) : la paire (bien, acquéreur) forme UNE seule cible logique,
// pas deux. `cycleCompatibilite` (entier, jamais un timestamp comme `ancreCycle` : aucun ancrage
// métier externe n'existe pour ce type, seulement un compteur de retours à compatible) porte la
// même fonction d'idempotence de cycle que `ancreCycle` pour 'inactivite_prospect_vendeur'.
export const evenementsMetier = pgTable(
  "evenements_metier",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    typeEvenement: text("type_evenement").notNull(),
    compteRenduVisiteId: uuid("compte_rendu_visite_id").references(() => comptesRendusVisite.id),
    prospectVendeurId: uuid("prospect_vendeur_id").references(() => prospectsVendeurs.id),
    compromisId: uuid("compromis_id").references(() => compromis.id),
    // ADR-061 — cible OFFRE des événements `offre_*` (NO ACTION : le journal est append-only et
    // aucune offre n'est supprimée). Jamais de `bien_id` posé en même temps : le bien se dérive
    // par `offre → bien`, et le CHECK « une seule cible » l'interdirait.
    offreId: uuid("offre_id").references(() => offres.id),
    // AUTOMATION_ENGINE_GENERALIZATION_V1 — cible MANDAT de `mandat_expire_bientot` (NO ACTION,
    // même raisonnement que `offreId` ci-dessus : journal append-only, aucun mandat supprimé). Le
    // bien se dérive par `mandat → bien` ; jamais de `bien_id` posé en même temps (CHECK « une seule
    // cible »). Contrairement à `mandat_signe` (toujours `prospectVendeurId`, non touché par ce
    // lot), cet événement porte l'identité du mandat lui-même : un renouvellement crée une nouvelle
    // ligne `mandats` (`remplace_mandat_id`), donc une occurrence authentiquement nouvelle.
    mandatId: uuid("mandat_id").references(() => mandats.id),
    // VISIT_NATIVE_LIFECYCLE_V1 (ADR-063) — cible ponctuelle de `visite_annulee` (NO ACTION, même
    // raisonnement append-only que `offreId`/`mandatId` : aucune Visite n'est jamais supprimée).
    // `visite_realisee` continue de cibler `compteRenduVisiteId`, contrat inchangé (ADR-041 §5) :
    // cette colonne ne sert qu'au NOUVEAU type `visite_annulee`, jamais aux deux ensemble sur la
    // même ligne (le CHECK « une seule cible » l'interdirait de toute façon).
    visiteId: uuid("visite_id").references(() => visites.id),
    // VISIT_SIGNED_FORM_V1 (ADR-063) — cible ponctuelle de `bon_visite_signe` (NO ACTION, même
    // raisonnement append-only que les autres cibles ci-dessus). Colonne DÉDIÉE plutôt que de
    // réutiliser `visiteId` : un même bon signé doit rester identifiable indépendamment du fait
    // qu'une Visite puisse un jour porter plusieurs bons/versions (§24 du brief).
    bonVisiteId: uuid("bon_visite_id").references(() => bonsVisite.id),
    ancreCycle: timestamp("ancre_cycle", { withTimezone: true }),
    bienId: uuid("bien_id").references(() => biens.id),
    acquereurId: uuid("acquereur_id").references(() => acquereurs.id),
    cycleCompatibilite: integer("cycle_compatibilite"),
    survenuLe: timestamp("survenu_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "evenements_metier_type_check",
      sql`${table.typeEvenement} IN (
        'visite_realisee','rdv_estimation_realise','mandat_signe','compromis_signe',
        'inactivite_prospect_vendeur','compatibilite_bien_acquereur_devenue_compatible',
        'offre_recue','offre_acceptee','offre_refusee','offre_retiree','offre_caduque',
        'compromis_realise','compromis_annule',
        'mandat_expire_bientot','offre_sans_decision','offre_acceptee_sans_compromis',
        'visite_annulee','bon_visite_signe',
        'visite_j_1','visite_sans_compte_rendu'
      )`
    ),
    // Étendu par ADR-036 : le couple (bien_id, acquereur_id), posé ENSEMBLE, compte désormais comme
    // une 4e cible logique possible — jamais une 5e/6e colonne comptée séparément (sinon un
    // événement de compatibilité, qui pose les deux, violerait "exactement une cible"). Le second
    // CHECK ci-dessous interdit indépendamment qu'une seule des deux colonnes soit posée seule.
    // Étendu par AUTOMATION_ENGINE_GENERALIZATION_V1 : `mandat_id` compte comme une 5e cible
    // logique possible, même principe que `offre_id`.
    check(
      "evenements_metier_une_seule_cible_check",
      sql`(
        (case when ${table.compteRenduVisiteId} is not null then 1 else 0 end) +
        (case when ${table.prospectVendeurId} is not null then 1 else 0 end) +
        (case when ${table.compromisId} is not null then 1 else 0 end) +
        (case when ${table.offreId} is not null then 1 else 0 end) +
        (case when ${table.mandatId} is not null then 1 else 0 end) +
        (case when ${table.visiteId} is not null then 1 else 0 end) +
        (case when ${table.bonVisiteId} is not null then 1 else 0 end) +
        (case when ${table.bienId} is not null and ${table.acquereurId} is not null then 1 else 0 end)
      ) = 1`
    ),
    check(
      "evenements_metier_bien_acquereur_ensemble_check",
      sql`(${table.bienId} IS NOT NULL) = (${table.acquereurId} IS NOT NULL)`
    ),
    uniqueIndex("evenements_metier_visite_unique")
      .on(table.typeEvenement, table.compteRenduVisiteId)
      .where(sql`${table.compteRenduVisiteId} IS NOT NULL`),
    // VISIT_NATIVE_LIFECYCLE_V1 — dédié à `visite_id` (distinct de l'index ci-dessus, qui porte sur
    // `compte_rendu_visite_id` malgré son nom hérité) : une occurrence par (type, visite), pour
    // `visite_annulee`.
    // VISIT_AUTOMATION_V1 — exclut désormais explicitement 'visite_j_1' (cyclique par nature, une
    // Visite reportée peut redevenir "demain" plusieurs fois) : sans cette exclusion, cet index
    // bloquerait à vie toute deuxième occurrence après un report, exactement le même raisonnement
    // qu'ADR-033 pour 'inactivite_prospect_vendeur' ci-dessous. 'visite_annulee' et
    // 'visite_sans_compte_rendu' restent ponctuelles (une seule occurrence possible par Visite,
    // jamais rejouée) et continuent de partager cet index générique.
    uniqueIndex("evenements_metier_visite_id_unique")
      .on(table.typeEvenement, table.visiteId)
      .where(sql`${table.visiteId} IS NOT NULL AND ${table.typeEvenement} <> 'visite_j_1'`),
    // Dédié au type cyclique 'visite_j_1' (VISIT_AUTOMATION_V1) — une occurrence par (Visite, date
    // prévue concernée) : `ancreCycle` porte ici la date prévue au moment du franchissement du seuil
    // J-1 (jamais `survenuLe`). Un report change la date prévue, donc l'ancre, et ouvre donc
    // légitimement une nouvelle occurrence possible ; la même ancre rejouée (double submit, scans
    // concurrents, ou la visite redevient candidate sans qu'aucun report n'ait eu lieu) ne duplique
    // jamais.
    uniqueIndex("evenements_metier_visite_j1_unique")
      .on(table.typeEvenement, table.visiteId, table.ancreCycle)
      .where(sql`${table.typeEvenement} = 'visite_j_1'`),
    // VISIT_SIGNED_FORM_V1 — une occurrence par bon pour `bon_visite_signe` (§24) : un bon ne peut
    // être signé qu'une fois (statut terminal `signe`, §11), donc au plus un événement par bon.
    uniqueIndex("evenements_metier_bon_visite_id_unique")
      .on(table.typeEvenement, table.bonVisiteId)
      .where(sql`${table.bonVisiteId} IS NOT NULL`),
    // Réservé aux types PONCTUELS sur prospectVendeurId (rdv_estimation_realise, mandat_signe) —
    // exclut explicitement 'inactivite_prospect_vendeur' (ADR-033), cyclique par nature : sans
    // cette exclusion, cet index bloquerait à vie toute deuxième occurrence de silence pour le
    // même prospect après un nouveau contact.
    uniqueIndex("evenements_metier_prospect_vendeur_unique")
      .on(table.typeEvenement, table.prospectVendeurId)
      .where(sql`${table.prospectVendeurId} IS NOT NULL AND ${table.typeEvenement} <> 'inactivite_prospect_vendeur'`),
    // Dédié au type cyclique : une occurrence par (prospect, ancre de cycle) — un nouveau contact
    // change l'ancre et ouvre donc une nouvelle occurrence possible ; la même ancre rejouée
    // (double submit du scan, scans concurrents) ne duplique jamais.
    uniqueIndex("evenements_metier_inactivite_prospect_vendeur_unique")
      .on(table.typeEvenement, table.prospectVendeurId, table.ancreCycle)
      .where(sql`${table.typeEvenement} = 'inactivite_prospect_vendeur'`),
    uniqueIndex("evenements_metier_compromis_unique")
      .on(table.typeEvenement, table.compromisId)
      .where(sql`${table.compromisId} IS NOT NULL`),
    // ADR-061 — types Offre PONCTUELS (cycle de vie irréversible : chaque transition survient au
    // plus une fois par offre) : une occurrence par (type, offre). Réutilisé tel quel par
    // AUTOMATION_ENGINE_GENERALIZATION_V1 pour `offre_sans_decision`/`offre_acceptee_sans_compromis`
    // (nouvelles valeurs de `typeEvenement` portant `offreId`, déjà couvertes par cet index générique
    // — aucun nouvel index nécessaire).
    uniqueIndex("evenements_metier_offre_unique")
      .on(table.typeEvenement, table.offreId)
      .where(sql`${table.offreId} IS NOT NULL`),
    // AUTOMATION_ENGINE_GENERALIZATION_V1 — cible MANDAT ponctuelle (une occurrence par mandat : un
    // renouvellement crée une nouvelle ligne `mandats`, donc une nouvelle occurrence légitime).
    uniqueIndex("evenements_metier_mandat_unique")
      .on(table.typeEvenement, table.mandatId)
      .where(sql`${table.mandatId} IS NOT NULL`),
    // Dédié au type cyclique de compatibilité (ADR-036), même principe que l'index ci-dessus pour
    // 'inactivite_prospect_vendeur' : une occurrence par (bien, acquéreur, cycle) — le même cycle
    // rejoué (retry exact, deux synchronisations concurrentes de la même paire) ne duplique jamais ;
    // un retour ultérieur à compatible incrémente le cycle et ouvre donc une nouvelle occurrence.
    uniqueIndex("evenements_metier_compatibilite_unique")
      .on(table.typeEvenement, table.bienId, table.acquereurId, table.cycleCompatibilite)
      .where(sql`${table.typeEvenement} = 'compatibilite_bien_acquereur_devenue_compatible'`),
  ]
);

// Snapshot d'exécution d'une règle pour un événement précis (ADR-032). Créée dans LA MÊME
// transaction que l'événement et la mutation métier déclenchante (jamais après coup) : la
// décision "cette règle devait-elle réagir ?" est figée au moment où l'événement survient, à
// l'activation alors en vigueur — activer une règle plus tard ne traite jamais rétroactivement
// les événements passés (aucune ligne n'existe pour eux).
//
// `UNIQUE(regle_code, evenement_id)` est LA clé d'idempotence d'exécution — jamais
// `taches.origineCode` seul (insuffisant : une même règle s'exécute pour plusieurs objets).
//
// Trois états dérivés de deux timestamps terminaux (jamais un troisième "incertain" : contrairement
// à un envoi Gmail, créer une tâche est une écriture Postgres locale, sans ambiguïté réseau) :
// `reussieLe` posé -> "reussie" ; `echoueeLe` posé -> "echouee" ; ni l'un ni l'autre -> "a_traiter"
// (état normal juste après le COMMIT de la transaction métier, avant le traitement synchrone qui
// suit immédiatement — mais aussi l'état laissé si le process s'arrête entre les deux : jamais
// perdu, jamais confondu avec "traité", voir deriverEtatExecutionAutomatisation).
//
// `tacheId` SET NULL (comme `taches.*Id` vers leurs cibles) : l'audit peut survivre même si la
// tâche produite venait un jour à disparaître (aucune suppression n'existe aujourd'hui).
export const executionsAutomatisation = pgTable(
  "executions_automatisation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    regleCode: text("regle_code").notNull(),
    evenementId: uuid("evenement_id")
      .notNull()
      .references(() => evenementsMetier.id),
    tacheId: uuid("tache_id").references(() => taches.id, { onDelete: "set null" }),
    demarreeLe: timestamp("demarree_le", { withTimezone: true }).notNull().defaultNow(),
    reussieLe: timestamp("reussie_le", { withTimezone: true }),
    echoueeLe: timestamp("echouee_le", { withTimezone: true }),
    erreurTechnique: text("erreur_technique"),
    // ADR-038 — observabilité/plafond de la reprise après crash, JAMAIS la source de la garantie
    // d'idempotence (portée par UNIQUE(regle_code, evenement_id) + la transaction unique effet+
    // reussieLe déjà existante, voir traiterUneExecution, moteur.ts). Un hard crash peut empêcher
    // l'écriture de cet incrément lui-même (il vit dans sa propre petite transaction, séparée de la
    // transaction de traitement) — ce compteur reste donc une estimation observable des tentatives
    // effectivement enregistrées, jamais une preuve mathématique exhaustive.
    nombreTentatives: integer("nombre_tentatives").notNull().default(0),
    derniereTentativeLe: timestamp("derniere_tentative_le", { withTimezone: true }),
  },
  (table) => [
    check(
      "executions_automatisation_regle_code_check",
      sql`${table.regleCode} IN (
        'suivi_apres_visite','suivi_apres_rdv_estimation',
        'preparation_apres_mandat','preparation_dossier_notaire_apres_compromis',
        'inactivite_prospect_vendeur','nouveau_match_bien_acquereur',
        'retour_vendeur_apres_visite',
        'mandat_expire_bientot','offre_sans_decision','offre_acceptee_sans_compromis',
        'visite_j_1','visite_sans_compte_rendu'
      )`
    ),
    check("executions_automatisation_nombre_tentatives_positif_check", sql`${table.nombreTentatives} >= 0`),
    unique("executions_automatisation_regle_evenement_unique").on(table.regleCode, table.evenementId),
    // ADR-047 — défense en profondeur avant exposition Internet : la garantie "au plus une
    // exécution automatique par tâche" était jusqu'ici portée uniquement par la discipline du
    // moteur (traiterUneExecution) et la lecture fail-closed (getExecutionAutomatisationParTacheId).
    // NULL autorisé (plusieurs exécutions sans tacheId coexistent légitimement — construireTache()
    // retournant undefined est un succès honnête, pas une erreur, voir ADR-032).
    unique("executions_automatisation_tache_id_unique").on(table.tacheId),
  ]
);

// Activation par WORKSPACE et par règle (ADR-032, portée multi-workspace par
// WORKSPACE_SCOPING_V2B5). Absence de ligne = INACTIF (jamais actif par défaut) : une règle ajoutée
// au catalogue TypeScript n'entre jamais en production silencieusement du seul fait d'une
// migration/déploiement — seule une ligne explicite `active = true` (posée ici par un geste
// délibéré, humain ou de seed documenté) fait réagir le moteur POUR CE WORKSPACE. Bascule visible
// et explicite depuis /automatisations. Un workspace nouvellement créé n'a donc aucune ligne, donc
// aucune règle active : la création reste paresseuse, au premier geste d'activation.
export const configurationsAutomatisation = pgTable(
  "configurations_automatisation",
  {
    regleCode: text("regle_code").notNull(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`. Ici la
    // colonne fait aussi partie de la CLÉ : l'identité d'une configuration est le couple
    // (workspace, règle), jamais la règle seule. La règle, elle, reste globale (catalogue
    // TypeScript) ; seule sa configuration se décline par workspace.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    active: boolean("active").notNull().default(false),
    // Paramètre produit explicite (ADR-033), pas une constante cachée — GÉNÉRALISÉ par
    // AUTOMATION_ENGINE_GENERALIZATION_V1 (colonne renommée depuis `seuil_jours_inactivite`, qui ne
    // servait qu'à une seule règle) : n'a de sens que pour les règles temporelles à seuil
    // (`inactivite_prospect_vendeur`, `mandat_expire_bientot`, `offre_sans_decision`,
    // `offre_acceptee_sans_compromis`), NULL pour les autres règles ET par défaut. Chaque règle
    // possède sa PROPRE ligne par workspace (PK = (workspaceId, regleCode)) : un même nom de colonne
    // réutilisé par plusieurs lignes n'est jamais ambigu, sa signification ("jours d'inactivité",
    // "jours avant échéance", "jours sans décision"...) se lit au niveau de la ligne, jamais de la
    // colonne. Une règle qui a
    // besoin d'un seuil ne peut jamais être activée tant qu'il n'est pas renseigné (garde
    // applicative dans la Server Action, pas un CHECK croisé avec `active` ici — cohérent avec
    // ADR-007, la validation métier vit dans la Server Action, pas dans le schéma).
    seuilJours: integer("seuil_jours"),
    modifieLe: timestamp("modifie_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // WORKSPACE_SCOPING_V2B5 (migration 0054) — l'identité d'une configuration est le COUPLE. Avant
    // ce lot la PK portait sur `regle_code` seul : deux workspaces ne pouvaient pas configurer la
    // même règle, et l'`ON CONFLICT` des writers faisait écraser la ligne de l'un par l'autre.
    primaryKey({ columns: [table.workspaceId, table.regleCode] }),
    check(
      "configurations_automatisation_regle_code_check",
      sql`${table.regleCode} IN (
        'suivi_apres_visite','suivi_apres_rdv_estimation',
        'preparation_apres_mandat','preparation_dossier_notaire_apres_compromis',
        'inactivite_prospect_vendeur','nouveau_match_bien_acquereur',
        'retour_vendeur_apres_visite',
        'mandat_expire_bientot','offre_sans_decision','offre_acceptee_sans_compromis',
        'visite_j_1','visite_sans_compte_rendu'
      )`
    ),
    check(
      "configurations_automatisation_seuil_positif_check",
      sql`${table.seuilJours} IS NULL OR ${table.seuilJours} > 0`
    ),
  ]
);

// Journal technique des passages du scanner temporel (ADR-033) — mutation contrôlée, pas
// append-only strict : une ligne est insérée au DÉMARRAGE (demarreLe) puis complétée à la FIN
// (termineLe + compteurs, ou erreurTechnique) par runScanAutomatisationRepository.ts. Un run resté
// sans termineLe (crash pendant le scan) reste honnêtement visible comme tel — voir
// deriverEtatRunScanAutomatisation (types/automatisation.ts). Aucune donnée personnelle : jamais
// un identifiant de prospect ni de bien, seulement des compteurs agrégés.
export const runsScanAutomatisation = pgTable(
  "runs_scan_automatisation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    regleCode: text("regle_code").notNull(),
    demarreLe: timestamp("demarre_le", { withTimezone: true }).notNull().defaultNow(),
    // ORDRE TOTAL du journal, et rien d'autre. `demarre_le` vaut `now()`, c'est-à-dire le
    // `transaction_timestamp()` : deux scans concurrents (l'endpoint de scan n'a aucun verrou, et
    // c'est voulu) peuvent démarrer dans la même microseconde, et `demarre_le` seul cesse alors
    // d'être un ordre. Aucune autre colonne ne pouvait le départager honnêtement : `id` est un uuid
    // aléatoire sans chronologie, `termine_le` est NULL tant que le run tourne et un run démarré
    // plus tard peut finir plus tôt. Cette séquence est donc la seule notion d'ordre total que le
    // modèle possède — allouée à l'INSERT, donc dans l'ordre réel des démarrages.
    //
    // Volontairement ABSENTE de `RunScanAutomatisation` (types/automatisation.ts) : c'est une clé
    // d'ordre, jamais une donnée à afficher ni à comparer dans une règle métier.
    ordre: bigint("ordre", { mode: "number" }).generatedAlwaysAsIdentity(),
    termineLe: timestamp("termine_le", { withTimezone: true }),
    nombreCandidats: integer("nombre_candidats"),
    nombreOccurrencesCreees: integer("nombre_occurrences_creees"),
    erreurTechnique: text("erreur_technique"),
  },
  (table) => [
    // 'nouveau_match_bien_acquereur'/'retour_vendeur_apres_visite' volontairement absentes : ces
    // règles ne réagissent qu'à un événement direct, jamais à un scan temporel — aucune ligne de ce
    // journal ne les concernera jamais. AUTOMATION_ENGINE_GENERALIZATION_V1 ajoute ses 3 règles
    // temporelles, seules celles-ci créent effectivement un run.
    check(
      "runs_scan_automatisation_regle_code_check",
      sql`${table.regleCode} IN (
        'suivi_apres_visite','suivi_apres_rdv_estimation',
        'preparation_apres_mandat','preparation_dossier_notaire_apres_compromis',
        'inactivite_prospect_vendeur',
        'mandat_expire_bientot','offre_sans_decision','offre_acceptee_sans_compromis',
        'visite_j_1','visite_sans_compte_rendu'
      )`
    ),
  ]
);

// Mémoire technique de dernière observation par paire (ADR-036) — sert UNIQUEMENT à détecter une
// transition, jamais à afficher ou décider qu'une paire est compatible : la source de vérité du
// matching reste exclusivement evaluerCompatibilite() (src/lib/compatibilite/), relue à chaque
// affichage. Clé logique = clé primaire composite (bienId, acquereurId), même précédent que
// configurations_automatisation (regleCode en PK directe) — pas d'UUID de substitution, il n'existe
// pas de second axe d'identité pour une paire.
//
// `dernierStatut` reflète la dernière sortie honnête d'evaluerCompatibilite() — jamais détourné
// pour représenter autre chose (l'archivage, notamment, ne le touche jamais).
// `dansPerimetreActif` est un axe TECHNIQUE orthogonal, jamais un quatrième statut ADR-034 : faux
// uniquement lorsque le bien ou l'acquéreur de la paire est archivé. La transition vers "nouveau
// match" se lit sur la conjonction des deux : dans_perimetre_actif ET dernier_statut = 'compatible'
// (voir src/lib/compatibilite/synchronisation.ts).
// `cycleCompatibilite` : compteur (jamais un timestamp, aucun ancrage métier externe n'existe ici)
// incrémenté uniquement au moment où cette conjonction passe de faux à vrai — porte la même clé
// d'idempotence d'événement que `ancreCycle` pour 'inactivite_prospect_vendeur' (ADR-033), voir
// evenements_metier.cycle_compatibilite.
// Pas de CASCADE sur les deux FK : ni biens ni acquereurs ne sont jamais supprimés physiquement
// dans ce produit (archivage seulement, ADR-012) — NO ACTION (défaut Drizzle) suffit.
//
// ADR-054 — FEUILLE, donc AUCUN `workspace_id` : `bienId` et `acquereurId` sont deux FK NOT NULL
// vers des parents eux-mêmes possédés, l'appartenance est donc entièrement dérivable. La liste
// illustrative d'ADR-054 (§Répartition) la citait parmi les racines ; c'est la RÈGLE de l'ADR
// (§7 : "une feuille ne duplique jamais l'appartenance de son parent") qui s'applique, vérifiée ici
// sur le schéma réel plutôt que recopiée depuis une liste.
export const compatibilitesBienAcquereurEtat = pgTable(
  "compatibilites_bien_acquereur_etat",
  {
    bienId: uuid("bien_id")
      .notNull()
      .references(() => biens.id),
    acquereurId: uuid("acquereur_id")
      .notNull()
      .references(() => acquereurs.id),
    dernierStatut: text("dernier_statut").notNull(),
    dansPerimetreActif: boolean("dans_perimetre_actif").notNull().default(true),
    cycleCompatibilite: integer("cycle_compatibilite").notNull().default(0),
    observeLe: timestamp("observe_le", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.bienId, table.acquereurId] }),
    check(
      "compatibilites_bien_acquereur_etat_statut_check",
      sql`${table.dernierStatut} IN ('compatible','incompatible','a_verifier')`
    ),
    check("compatibilites_bien_acquereur_etat_cycle_positif_check", sql`${table.cycleCompatibilite} >= 0`),
  ]
);

// Handoff durable de resynchronisation (ADR-036) — garantit qu'une mutation susceptible de changer
// des compatibilités ne peut jamais être perdue entre son commit et le traitement effectif : la
// ligne est insérée DANS LA MÊME TRANSACTION que la mutation source (jamais après coup), donc soit
// les deux commitent ensemble, soit ni l'une ni l'autre. Traitée normalement de façon synchrone
// juste après le commit (même requête, aucun worker) ; le filet de sécurité pour un crash exactement
// entre les deux est le balayage protégé (/api/compatibilite/scan), même patron que le scan
// temporel ADR-033.
//
// File d'attente, PAS un registre de faits : contrairement à evenements_metier, un doublon ici est
// inoffensif (retraiter deux fois la même source est un no-op idempotent en aval) — aucune
// contrainte UNIQUE stricte n'est donc nécessaire. Deux index partiels (ci-dessous) activent
// toutefois un coalescing optionnel : tant qu'une ligne pour une source donnée reste non traitée,
// une nouvelle demande pour la MÊME source met à jour cette ligne (`ON CONFLICT ... DO UPDATE`,
// voir resynchronisationRepository.ts) plutôt que d'en empiler une nouvelle — sans jamais risquer de
// perdre une demande concurrente : dès qu'une ligne est marquée traitée, elle sort du prédicat
// partiel et une demande arrivée entre-temps crée naturellement une nouvelle ligne plutôt que
// d'entrer en conflit avec une ligne déjà verrouillée par le traitement en cours.
//
// Discriminée par source, même principe que evenements_metier (bienId XOR acquereurId, jamais un
// couple générique {type, id}) — le CHECK impose exactement une des deux.
export const compatibilitesARessynchroniser = pgTable(
  "compatibilites_a_resynchroniser",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    bienId: uuid("bien_id").references(() => biens.id),
    acquereurId: uuid("acquereur_id").references(() => acquereurs.id),
    demandeeLe: timestamp("demandee_le", { withTimezone: true }).notNull().defaultNow(),
    // NULL = reste à traiter (jamais tenté, ou tentative précédente en échec — voir
    // derniereErreur). Non-NULL = traitement terminé sans exception pour toutes les paires
    // concernées. Contrairement à executions_automatisation.echoueeLe (terminal, une décision
    // métier), un échec ici n'est jamais terminal : la ligne reste éligible au retraitement tant
    // qu'elle n'a pas explicitement réussi — la correction prime, jamais de perte silencieuse.
    traiteeLe: timestamp("traitee_le", { withTimezone: true }),
    derniereTentativeLe: timestamp("derniere_tentative_le", { withTimezone: true }),
    derniereErreur: text("derniere_erreur"),
  },
  (table) => [
    check(
      "compatibilites_a_resynchroniser_une_seule_source_check",
      sql`(
        (case when ${table.bienId} is not null then 1 else 0 end) +
        (case when ${table.acquereurId} is not null then 1 else 0 end)
      ) = 1`
    ),
    uniqueIndex("compatibilites_a_resynchroniser_bien_en_attente_unique")
      .on(table.bienId)
      .where(sql`${table.bienId} IS NOT NULL AND ${table.traiteeLe} IS NULL`),
    uniqueIndex("compatibilites_a_resynchroniser_acquereur_en_attente_unique")
      .on(table.acquereurId)
      .where(sql`${table.acquereurId} IS NOT NULL AND ${table.traiteeLe} IS NULL`),
  ]
);

// RETENTION_ENGINE_FOUNDATION_DRY_RUN_V1 (ADR-066) — journal technique du moteur de rétention.
//
// CES DEUX TABLES NE SUPPRIMENT RIEN, et la seconde reste VIDE à la sortie de ce lot. Elles sont la
// fondation d'un journal, pas un moteur de purge : la doctrine en vigueur reste la conservation
// indéfinie (ADR-012, ADR-013) et `RETENTION_ENFORCEMENT_V1_LIVRE` reste à `false`.
//
// Deux niveaux, exactement comme le couple déjà éprouvé `runs_scan_automatisation` /
// `executions_automatisation` : un RUN dit qu'un balayage a eu lieu et ce qu'il a compté ; une
// ACTION dira qu'une donnée précise a été traitée. Les confondre produirait soit un journal qui ne
// prouve rien (un compteur sans entité), soit un journal qui en dit trop (une ligne par candidat
// détecté, c'est-à-dire un index permanent des personnes bientôt effaçables).
export const runsRetention = pgTable(
  "runs_retention",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // ADR-054 — appartenance (OWNERSHIP). Rationale complet : voir `biens.workspaceId`. Un run
    // porte SON workspace : une politique peut être calculable dans A et bloquée dans B, et le
    // balayage machine est global mais jamais trans-workspace dans ses résultats.
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // `'apply'` figure dans le vocabulaire et AUCUN chemin de ce lot ne peut l'écrire : le refus est
    // applicatif (`executerDryRunRetention`) et routier, pas seulement conventionnel. La valeur
    // existe pour que le jour où une purge sera livrée, son journal ne soit pas distinguable d'un
    // dry-run par une colonne ajoutée après coup — ce qui rendrait l'historique antérieur muet sur
    // ce qu'il était.
    mode: text("mode").notNull(),
    demarreLe: timestamp("demarre_le", { withTimezone: true }).notNull().defaultNow(),
    // ORDRE TOTAL du journal, et rien d'autre — même rationale que
    // `runs_scan_automatisation.ordre` : `demarre_le` vaut `now()` et ne départage pas deux runs
    // démarrés dans la même microseconde, `id` est un uuid aléatoire sans chronologie.
    ordre: bigint("ordre", { mode: "number" }).generatedAlwaysAsIdentity(),
    termineLe: timestamp("termine_le", { withTimezone: true }),
    nombrePolitiques: integer("nombre_politiques"),
    nombreEligibles: integer("nombre_eligibles"),
    nombreBloquees: integer("nombre_bloquees"),
    erreurTechnique: text("erreur_technique"),
  },
  (table) => [
    check("runs_retention_mode_check", sql`${table.mode} IN ('dry-run','apply')`),
    index("runs_retention_workspace_demarre_idx").on(table.workspaceId, table.demarreLe),
  ]
);

// Journal des ACTIONS de rétention — créé vide, écrit par AUCUN chemin de ce lot.
//
// CE QU'IL NE DOIT JAMAIS CONTENIR : nom, prénom, email, téléphone, adresse, texte libre, snapshot,
// contenu de document, image de signature. Un journal de purge qui recopierait la donnée purgée
// n'aurait pas appliqué la politique de conservation, il l'aurait déplacée. `entity_type` +
// `entity_id` suffisent à prouver qu'une ligne précise a été traitée ; ils ne permettent pas de
// reconstituer qui elle désignait une fois la donnée partie, et c'est exactement la propriété
// recherchée.
//
// `action` n'admet aujourd'hui qu'une seule valeur, et c'est délibérément fail-closed : aucune
// capacité de suppression n'existe, donc aucun verbe de suppression n'est accepté par la base. Le
// lot qui livrera réellement une suppression élargira ce CHECK par migration — un INSERT prématuré
// de `'DELETE_DB'` est refusé par PostgreSQL d'ici là, pas seulement par une revue de code.
export const actionsRetention = pgTable(
  "actions_retention",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Pas de CASCADE : un journal ne perd pas ses lignes parce que son run a disparu, et aucun run
    // n'est jamais supprimé (même doctrine que `evenements_metier`, schema ci-dessus).
    runId: uuid("run_id")
      .notNull()
      .references(() => runsRetention.id),
    // ADR-054 §7 — FEUILLE de `runs_retention`, et donc AUCUN `workspace_id` ici. Le dupliquer
    // créerait une seconde vérité d'appartenance, qui peut diverger de celle du run : même
    // précédent qu'`executions_automatisation`, feuille de son événement. Le périmètre d'une action
    // est celui du balayage qui l'a produite, et il se lit par jointure sur `run_id`.
    //
    // (Le brief du chantier listait `workspace_id` parmi les colonnes minimales ; la garde
    // structurelle d'ADR-054 l'interdit pour une feuille, et elle n'a pas été affaiblie.)
    // Vocabulaire des politiques : celui de `lib/privacy/conservation.ts`, jamais un second.
    policyCode: text("policy_code").notNull(),
    entityType: text("entity_type").notNull(),
    // `text` et non `uuid` : toutes les racines du schéma n'ont pas un uuid pour identité
    // (`workspaces.id`, `connexions_google.identite_sub` sont des `text`). Jamais une FK vers
    // l'entité : la ligne du journal doit survivre à la disparition de ce qu'elle décrit, sans quoi
    // elle ne prouverait précisément pas la suppression.
    entityId: text("entity_id").notNull(),
    eligibleAt: timestamp("eligible_at", { withTimezone: true }),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
    action: text("action").notNull(),
    executedAt: timestamp("executed_at", { withTimezone: true }),
    result: text("result"),
    erreurTechnique: text("erreur_technique"),
  },
  (table) => [
    check("actions_retention_action_check", sql`${table.action} IN ('DRY_RUN_DETECTED')`),
    check("actions_retention_result_check", sql`${table.result} IS NULL OR ${table.result} IN ('SUCCES','ECHEC')`),
    check(
      "actions_retention_policy_code_check",
      sql`${table.policyCode} IN (
        'PROSPECT_MARKETING','CUSTOMER_MARKETING','SIGNED_VISIT_FORM',
        'SESSION','OIDC_STATE','GOOGLE_CONNECTION',
        'TRANSACTION_DOCUMENTS','FREE_TEXT_NOTES','ACTIVE_CLIENT_OR_PROJECT_DATA'
      )`
    ),
    index("actions_retention_run_idx").on(table.runId),
  ]
);

// LEGAL_HOLD_FOUNDATION_V1 (ADR-068) — suspension explicite de toute FUTURE suppression d'une
// ressource, quand une conservation est requise (contentieux, obligation, contrôle, demande
// juridique).
//
// CETTE TABLE NE SUPPRIME RIEN et n'en autorise rien : elle INTERDIT. C'est la troisième des trois
// briques qu'ADR-066 avait nommées manquantes pour SIGNED_VISIT_FORM, et `conservation.ts` déclarait
// déjà `legalHoldApplicable: true` sur cette seule politique (ADR-065) — ce lot branche enfin un
// modèle derrière cette déclaration, sans livrer la moindre purge.
//
// RACINE au sens d'ADR-054 : un hold porte SON `workspace_id`. Ce n'est pas une feuille de
// `bons_visite` — d'abord parce que `bons_visite` ne porte lui-même aucune appartenance (feuille de
// `visites -> biens`), ensuite parce qu'un hold n'est pas une donnée métier mais un ACTE
// d'administration du workspace, au même titre que `runs_retention`.
//
// AUCUNE FK vers la ressource protégée, et c'est une décision, pas un oubli :
//   - une FK `ON DELETE cascade` ferait disparaître l'historique du hold avec la ressource —
//     exactement ce qu'un registre de conservation ne doit jamais faire ;
//   - une FK `ON DELETE no action` protégerait la ressource au niveau SQL, mais protégerait AUSSI
//     pour l'éternité une ressource dont le hold a été LEVÉ (la ligne reste, par immutabilité), ce
//     qui rendrait la levée sans effet et donc le registre faux ;
//   - `entity_type` + `entity_id` suivent donc le précédent d'`actions_retention` : le registre
//     survit à ce qu'il décrit, et l'existence de la cible est prouvée à la POSE par une lecture
//     scopée au workspace, jamais par une contrainte qui aurait l'un des deux défauts ci-dessus.
//
// `entity_type` n'admet QUE les types réellement supportés par le produit. Un vocabulaire ouvert
// aurait permis de poser un hold sur un type que rien ne consulte — un hold qui ne protège rien est
// pire qu'un hold absent, parce qu'il se lit comme une protection.
export const legalHolds = pgTable(
  "legal_holds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    entityType: text("entity_type").notNull(),
    // `text` et non `uuid` : même raison qu'`actions_retention.entity_id` — toutes les racines du
    // schéma n'ont pas un uuid pour identité.
    entityId: text("entity_id").notNull(),
    // AUCUN `policy_code` : un hold protège la RESSOURCE, pas une politique. Le rattacher à une
    // politique aurait créé un trou fail-open — un hold posé pour SIGNED_VISIT_FORM ne protégerait
    // pas la même ligne d'une purge décidée au titre d'une autre catégorie.
    motifCode: text("motif_code").notNull(),
    // Justification OBLIGATOIRE et non vide. Un hold sans motif documenté ne peut être ni audité ni
    // levé en connaissance de cause ; la longueur minimale est en base pour qu'une chaîne d'un
    // caractère ne puisse pas tenir lieu de motivation.
    motif: text("motif").notNull(),
    poseLe: timestamp("pose_le", { withTimezone: true }).notNull().defaultNow(),
    // IDENTITÉ réelle du poseur : le `sub` OIDC de la session Atlas (ADR-047), déjà la clé
    // d'appartenance de `workspace_membres` et de `connexions_google`. Jamais l'email — un registre
    // de conservation n'a pas besoin d'une coordonnée pour désigner un auteur de façon stable.
    //
    // Aucune FK vers `workspace_membres` : la retirer d'un membre ne doit ni effacer ni bloquer
    // l'historique de ses actes, et une FK `no action` ferait précisément du registre un obstacle à
    // la gestion des membres. Même précédent que `connexions_google.identite_sub`.
    poseParIdentiteSub: text("pose_par_identite_sub").notNull(),
    // ÉTAT DÉRIVÉ, jamais stocké : actif <=> `leve_le IS NULL`. Une colonne `statut` en plus de ces
    // dates serait une seconde vérité, et le jour où les deux divergeraient c'est la plus
    // permissive qui piloterait la purge.
    leveLe: timestamp("leve_le", { withTimezone: true }),
    leveParIdentiteSub: text("leve_par_identite_sub"),
    motifLevee: text("motif_levee"),
    // ORDRE TOTAL du registre — même rationale que `runs_retention.ordre` : `pose_le` vaut `now()`
    // et ne départage pas deux poses dans la même microseconde, `id` est un uuid sans chronologie.
    ordre: bigint("ordre", { mode: "number" }).generatedAlwaysAsIdentity(),
  },
  (table) => [
    check("legal_holds_entity_type_check", sql`${table.entityType} IN ('bons_visite')`),
    check(
      "legal_holds_motif_code_check",
      sql`${table.motifCode} IN (
        'CONTENTIEUX','PRE_CONTENTIEUX','OBLIGATION_CONSERVATION',
        'CONTROLE_OU_AUDIT','DEMANDE_JURIDIQUE','AUTRE_MOTIF_DOCUMENTE'
      )`
    ),
    check("legal_holds_motif_non_vide_check", sql`length(btrim(${table.motif})) >= 10`),
    // COHÉRENCE DE LA LEVÉE, en tout ou rien : une levée est datée, attribuée ET motivée, ou elle
    // n'a pas eu lieu. Sans ce CHECK, un `UPDATE` partiel produirait un hold « levé » sans auteur ni
    // raison, c'est-à-dire la disparition silencieuse d'une protection que l'étape 4 interdit.
    check(
      "legal_holds_coherence_levee_check",
      sql`(${table.leveLe} IS NULL AND ${table.leveParIdentiteSub} IS NULL AND ${table.motifLevee} IS NULL)
        OR (${table.leveLe} IS NOT NULL AND ${table.leveParIdentiteSub} IS NOT NULL
            AND ${table.motifLevee} IS NOT NULL AND length(btrim(${table.motifLevee})) >= 10)`
    ),
    check("legal_holds_levee_apres_pose_check", sql`${table.leveLe} IS NULL OR ${table.leveLe} >= ${table.poseLe}`),
    // UNICITÉ LOGIQUE portée par la BASE, pas par une lecture-puis-écriture applicative : deux poses
    // simultanées du même hold ne peuvent pas passer toutes les deux, quel que soit l'entrelacement.
    //
    // La clé inclut `motif_code` À DESSEIN : plusieurs motifs distincts peuvent protéger la même
    // ressource en même temps (un contentieux ET un contrôle), et lever l'un ne doit pas lever
    // l'autre. Collapser à un seul hold par cible aurait été fail-open. Limite connue et assumée :
    // deux affaires distinctes de même motif se partagent un hold, dont le `motif` doit alors les
    // mentionner toutes deux (ADR-068, limites).
    uniqueIndex("legal_holds_cible_actif_unique")
      .on(table.workspaceId, table.entityType, table.entityId, table.motifCode)
      .where(sql`${table.leveLe} IS NULL`),
    // Lecture de l'interrogation chaude du moteur de rétention : « cette cible est-elle protégée ? ».
    index("legal_holds_cible_idx").on(table.workspaceId, table.entityType, table.entityId),
  ]
);

// RETENTION_QUARANTINE_FOUNDATION_V1 (ADR-069) — phase intermédiaire PERSISTANTE entre « cette ligne
// est éligible selon une politique de conservation » et une future purge qui n'existe pas.
//
// CE QUE LA QUARANTAINE N'EST PAS, et la liste compte autant que la table : elle ne déplace aucun
// fichier, ne cache rien à l'utilisateur, n'archive pas la ressource métier, ne modifie pas son
// contenu, ne supprime ni ligne ni fichier, n'anonymise rien et ne démarre AUCUN compte à rebours
// destructif. Elle est un ÉTAT DE RÉTENTION, auditable, et rien d'autre.
//
// L'ÉCHÉANCE NE SIGNIFIE JAMAIS « SUPPRIMABLE ». `revalidation_due_le` dit à partir de quand une
// REVALIDATION est exigée — politique toujours applicable, cible toujours présente, aucun legal hold
// actif. C'est le point de conception central : un modèle où une date atteinte rendrait une donnée
// supprimable transformerait un oubli de relecture en suppression automatique.
//
// RACINE (ADR-054 §7), même raisonnement que `legal_holds` (ADR-068) : la cible est générique
// (`entity_type` + `entity_id` en texte, sans FK) et `bons_visite` ne porte lui-même aucune
// appartenance. Le périmètre est donc porté par la table.
//
// AUCUNE FK vers la ressource mise en quarantaine, pour les deux mêmes raisons qu'ADR-068 : une
// `cascade` effacerait l'historique avec la ressource, une `no action` retiendrait pour toujours une
// ressource dont la quarantaine a été LEVÉE (la ligne reste, par immutabilité du registre).
//
// AUCUNE FK vers `runs_retention` non plus, et c'est une décision : rattacher une quarantaine au
// balayage qui a détecté l'éligibilité ferait dépendre un état de longue durée d'une ligne de
// journal, et ferait dériver son appartenance d'un scan ancien. Le brief l'évoquait comme
// « référence éventuelle » ; aucun consommateur ne la demande, et une colonne sans usage démontré
// n'est pas ajoutée (ADR-069, alternatives rejetées).
export const retentionQuarantines = pgTable(
  "retention_quarantines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    // POLICY_CODE, contrairement à `legal_holds` qui n'en porte pas : un hold protège la RESSOURCE
    // contre toute suppression, alors qu'une quarantine est ouverte AU TITRE d'une politique
    // précise. Deux politiques pourraient un jour mettre la même ligne en quarantaine pour des
    // échéances différentes, et les confondre rendrait la revalidation impossible à mener.
    //
    // Restreint à la seule politique dont l'échéance est calculable aujourd'hui
    // (`COMPUTABLE_DRY_RUN_ONLY`, ADR-066). Une politique bloquée ne peut produire aucun candidat :
    // l'accepter ici permettrait d'ouvrir une quarantaine que rien ne justifie.
    policyCode: text("policy_code").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    // Pourquoi CETTE ligne est entrée en quarantaine, en clair. `policy_code` dit au titre de quelle
    // règle ; ce texte dit sur quelle base la décision a été prise. L'entrée est un geste délibéré,
    // pas un effet de bord d'un scan : elle se motive.
    motif: text("motif").notNull(),
    entreLe: timestamp("entre_le", { withTimezone: true }).notNull().defaultNow(),
    entreParIdentiteSub: text("entre_par_identite_sub").notNull(),
    // NOT NULL et SANS DEFAUT : aucune durée de quarantaine n'est décidée dans le produit
    // (ADR-069 §durée). L'échéance est donc toujours fournie explicitement par l'appelant, jamais
    // calculée depuis la durée de CONSERVATION — confondre les deux ferait d'une règle de
    // conservation une autorisation de purge.
    revalidationDueLe: timestamp("revalidation_due_le", { withTimezone: true }).notNull(),
    // SORTIE NON DESTRUCTIVE. État dérivé, jamais stocké (ADR-012, même patron que `legal_holds`) :
    //   levee_le IS NOT NULL                      -> LEVEE
    //   revalidation_due_le <= maintenant         -> REVALIDATION_REQUISE
    //   sinon                                     -> EN_QUARANTAINE
    // Aucun de ces trois états ne signifie « supprimable », et aucune valeur du vocabulaire ne le
    // signifie : c'est ce qui rend l'absence d'auto-purge structurelle plutôt que déclarative.
    leveeLe: timestamp("levee_le", { withTimezone: true }),
    leveeParIdentiteSub: text("levee_par_identite_sub"),
    causeLevee: text("cause_levee"),
    motifLevee: text("motif_levee"),
    // ORDRE TOTAL du registre — même rationale que `runs_retention.ordre` et `legal_holds.ordre`.
    ordre: bigint("ordre", { mode: "number" }).generatedAlwaysAsIdentity(),
  },
  (table) => [
    check("retention_quarantines_policy_code_check", sql`${table.policyCode} IN ('SIGNED_VISIT_FORM')`),
    check("retention_quarantines_entity_type_check", sql`${table.entityType} IN ('bons_visite')`),
    check("retention_quarantines_motif_non_vide_check", sql`length(btrim(${table.motif})) >= 10`),
    check(
      "retention_quarantines_cause_levee_check",
      sql`${table.causeLevee} IS NULL OR ${table.causeLevee} IN (
        'DECISION_MANUELLE','POLITIQUE_NON_APPLICABLE','CIBLE_DISPARUE','LEGAL_HOLD_POSE'
      )`
    ),
    // COHÉRENCE DE LA LEVÉE, en tout ou rien : datée, attribuée, causée ET motivée, ou rien. Sans ce
    // CHECK, un UPDATE partiel produirait une quarantaine « levée » sans auteur ni raison — la
    // disparition silencieuse d'un état que ce lot doit rendre auditable.
    check(
      "retention_quarantines_coherence_levee_check",
      sql`(${table.leveeLe} IS NULL AND ${table.leveeParIdentiteSub} IS NULL
           AND ${table.causeLevee} IS NULL AND ${table.motifLevee} IS NULL)
        OR (${table.leveeLe} IS NOT NULL AND ${table.leveeParIdentiteSub} IS NOT NULL
            AND ${table.causeLevee} IS NOT NULL
            AND ${table.motifLevee} IS NOT NULL AND length(btrim(${table.motifLevee})) >= 10)`
    ),
    check("retention_quarantines_levee_apres_entree_check", sql`${table.leveeLe} IS NULL OR ${table.leveeLe} >= ${table.entreLe}`),
    // Une échéance antérieure à l'entrée produirait une quarantaine née « expirée », donc exigeant
    // une revalidation qu'aucun délai n'a permis de préparer.
    check("retention_quarantines_echeance_apres_entree_check", sql`${table.revalidationDueLe} >= ${table.entreLe}`),
    // UNICITÉ LOGIQUE portée par la BASE : une seule quarantaine ACTIVE par cible et par politique.
    // Partielle, donc une cible dont la quarantaine a été levée peut en recevoir une nouvelle — ce
    // qu'un index total aurait interdit pour toujours.
    uniqueIndex("retention_quarantines_cible_active_unique")
      .on(table.workspaceId, table.entityType, table.entityId, table.policyCode)
      .where(sql`${table.leveeLe} IS NULL`),
    index("retention_quarantines_cible_idx").on(table.workspaceId, table.entityType, table.entityId),
  ]
);
