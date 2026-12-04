import { and, count, desc, eq, getTableColumns, ilike, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb, type Executeur } from "@/db/client";
import { biens as biensTable, historiquePrixBien as historiquePrixBienTable } from "@/db/schema";
import { biens as biensDemo, getBienById as getBienDemoById } from "@/data/biens";
import type { Bien, TypeBien, StatutMandat, Exterieur, ChargeHonoraires } from "@/types/bien";
import type { PageResultat } from "@/types/pagination";
import { photoPrincipaleIdSubquery } from "./photoBienRepository";
import { existeMandatCanonique } from "./mandatRepository";

type LigneBien = typeof biensTable.$inferSelect;

// Étend Bien d'un unique champ optionnel, additif — jamais posé sur Bien lui-même (ADR-052 : pas
// de photoUrl, pas de couplage du type métier de base à la galerie photo). Seuls listerBiens() et
// rechercherBiensPage() le renseignent (§16) : les repères chiffrés/`getBienById`/toutes les
// mutations continuent de manipuler `Bien` tel quel, sans changement.
export type BienAvecPhotoPrincipale = Bien & { photoPrincipaleId?: string };

function ligneVersBienAvecPhoto(ligne: LigneBien & { photoPrincipaleId: string | null }): BienAvecPhotoPrincipale {
  return { ...ligneVersBien(ligne), photoPrincipaleId: ligne.photoPrincipaleId ?? undefined };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Bugfix pilote : le repli mock ci-dessous ne doit jamais atteindre la production (des id non-UUID
// comme "bien-001" y sont inutilisables comme FK réelle — voir la contamination Postgres
// SQLSTATE 22P02 constatée sur un id de démonstration analogue). Hors production (dev/tests),
// comportement historique inchangé.
function estProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

// NULL Postgres -> undefined métier, jamais interprété comme false/"aucun" : c'est la seule
// traduction qui préserve la sémantique "champ absent = inconnu" au-delà de la frontière DB.
function ligneVersBien(ligne: LigneBien): Bien {
  return {
    id: ligne.id,
    reference: ligne.reference,
    titre: ligne.titre,
    type: ligne.type as TypeBien,
    adresse: ligne.adresse,
    ville: ligne.ville,
    codePostal: ligne.codePostal,
    surface: ligne.surface,
    pieces: ligne.pieces,
    prix: ligne.prix,
    statutMandat: ligne.statutMandat as StatutMandat,
    dateMandat: ligne.dateMandat,
    caracteristiques: ligne.caracteristiques,
    description: ligne.description,
    etage: ligne.etage ?? undefined,
    ascenseur: ligne.ascenseur ?? undefined,
    parking: ligne.parking ?? undefined,
    exterieur: (ligne.exterieur as Exterieur | null) ?? undefined,
    nomCopropriete: ligne.nomCopropriete ?? undefined,
    chargeHonoraires: (ligne.chargeHonoraires as ChargeHonoraires | null) ?? undefined,
    codeInseeCommune: ligne.codeInseeCommune ?? undefined,
    creeLe: ligne.creeLe.toISOString(),
    archiveLe: ligne.archiveLe?.toISOString(),
    offreEnCoursLe: ligne.offreEnCoursLe?.toISOString(),
    compromisSigneLe: ligne.compromisSigneLe?.toISOString(),
  };
}

// Biens réels si au moins un existe, sinon les biens de démonstration — jamais un mélange : une
// fois un premier bien réel créé, le pool de correspondance floue ne doit plus jamais inclure de
// biens fictifs. La bascule elle-même compte TOUTES les lignes réelles (archivées comprises) —
// seul le résultat retourné exclut les archivés (ADR-012) : un catalogue entièrement archivé ne
// doit jamais retomber sur les mocks.
export async function listerBiens(): Promise<BienAvecPhotoPrincipale[]> {
  try {
    const lignes = await getDb()
      .select({ ...getTableColumns(biensTable), photoPrincipaleId: photoPrincipaleIdSubquery })
      .from(biensTable);
    if (lignes.length > 0) return lignes.filter((l) => !l.archiveLe).map(ligneVersBienAvecPhoto);
  } catch (erreur) {
    console.error("[biens] lecture Postgres indisponible :", erreur);
    if (estProduction()) throw erreur;
    return biensDemo;
  }
  if (estProduction()) return [];
  return biensDemo;
}

// Réservé aux consommateurs qui ont besoin d'entités structurellement persistées (FK-able) — ADR-036
// (synchroniseur de compatibilité) uniquement. Même principe que listerBiensArchives() ci-dessous :
// interroge la table réelle directement, AUCUN repli mock quel que soit le nombre de lignes réelles
// (contrairement à listerBiens(), qui bascule entièrement sur data/biens.ts tant que la table est
// vide). Ne remplace jamais listerBiens() : le comportement produit existant (UI, matching flou)
// reste strictement inchangé, cette fonction n'est appelée par aucun des deux.
export async function listerBiensActifsPersistes(): Promise<Bien[]> {
  const lignes = await getDb().select().from(biensTable);
  return lignes.filter((l) => !l.archiveLe).map(ligneVersBien);
}

// VISIT_NATIVE_ENTRY_V1 — lecteurs SCOPÉS WORKSPACE (ADR-054), réservés aux nouvelles surfaces
// qui ne doivent jamais révéler une entité d'un autre workspace (formulaire de planification de
// visite). Filtrage SQL direct (jamais une liste globale filtrée en JS), une requête, aucun repli
// mock, archivés exclus. `listerBiens()` (lecteur global à repli démo) reste inchangé pour ses
// appelants legacy.
export async function listerBiensActifsDuWorkspace(workspaceId: string, executeur: Executeur = getDb()): Promise<Bien[]> {
  const lignes = await executeur
    .select()
    .from(biensTable)
    .where(and(eq(biensTable.workspaceId, workspaceId), isNull(biensTable.archiveLe)))
    .orderBy(desc(biensTable.creeLe), desc(biensTable.id));
  return lignes.map(ligneVersBien);
}

// WORKSPACE_SCOPING_V2C2 — même contrat que `listerBiensActifsDuWorkspace`, avec en plus la photo
// principale (sous-requête corrélée, ADR-052). La fiche Acquéreur en a besoin : son panneau de
// biens compatibles affiche une vignette, et c'est la SEULE raison pour laquelle elle lisait encore
// `listerBiens()` — le catalogue entier, tous workspaces confondus. Deux lecteurs plutôt qu'un
// `photoPrincipaleId` ajouté au lecteur existant : le formulaire de planification de visite n'a
// jamais besoin de la photo, et lui imposer la sous-requête coûterait sans rien rendre.
export async function listerBiensActifsAvecPhotoDuWorkspace(
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<BienAvecPhotoPrincipale[]> {
  const lignes = await executeur
    .select({ ...getTableColumns(biensTable), photoPrincipaleId: photoPrincipaleIdSubquery })
    .from(biensTable)
    .where(and(eq(biensTable.workspaceId, workspaceId), isNull(biensTable.archiveLe)))
    .orderBy(desc(biensTable.creeLe), desc(biensTable.id));
  return lignes.map(ligneVersBienAvecPhoto);
}

// Un bien du workspace de session, par id — un id inconnu ou d'un autre workspace est INTROUVABLE,
// indistinguable : rien de l'autre périmètre n'est jamais rendu (pas même l'existence).
export async function getBienDuWorkspace(id: string, workspaceId: string, executeur: Executeur = getDb()): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await executeur
    .select()
    .from(biensTable)
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .limit(1);
  return ligne ? ligneVersBien(ligne) : undefined;
}

// Réservé aux biens réels archivés — aucun repli mock (un bien mocké ne peut pas être archivé).
export async function listerBiensArchives(): Promise<Bien[]> {
  try {
    const lignes = await getDb().select().from(biensTable);
    return lignes.filter((l) => l.archiveLe).map(ligneVersBien);
  } catch (erreur) {
    console.error("[biens] lecture Postgres indisponible :", erreur);
    return [];
  }
}

// ADR-048 — recherche + pagination serveur, réservée à la page /biens. Ne remplace jamais
// listerBiens() : cockpit, dashboard et <select> de contexte continuent d'appeler la fonction
// existante, intégralement, sans pagination. Aucun repli mock (contrairement à listerBiens()) : la
// recherche/pagination n'a pas de sens sur le jeu de démonstration.
//
// Ordre déterministe explicite (ADR-048) : `creeLe DESC, id DESC` — voir clientRepository.ts pour
// la justification complète (aucun repository de ce projet n'avait d'ORDER BY avant cette ADR).
// WORKSPACE_SCOPING_V2B1 (ADR-054) — le périmètre entre dans `conditions`, donc dans LA MÊME
// clause que la recherche et l'archivage : il s'applique avant l'`ORDER BY`, avant le `LIMIT`, et
// il est partagé par le `COUNT`. C'est la seule forme qui donne un total juste et des pages
// pleines ; filtrer après pagination donnerait des pages trouées et un total faux.
export async function rechercherBiensPage(params: {
  workspaceId: string;
  q?: string;
  archives: boolean;
  page: number;
  parPage: number;
}): Promise<PageResultat<BienAvecPhotoPrincipale>> {
  const texte = params.q?.trim();
  const conditionArchive = params.archives ? isNotNull(biensTable.archiveLe) : isNull(biensTable.archiveLe);
  const conditionTexte: SQL | undefined = texte
    ? or(
        ilike(biensTable.reference, `%${texte}%`),
        ilike(biensTable.adresse, `%${texte}%`),
        ilike(biensTable.ville, `%${texte}%`)
      )
    : undefined;
  const conditionPerimetre = eq(biensTable.workspaceId, params.workspaceId);
  const conditions = conditionTexte
    ? and(conditionPerimetre, conditionArchive, conditionTexte)
    : and(conditionPerimetre, conditionArchive);

  const page = Math.max(1, Math.floor(params.page) || 1);
  const offset = (page - 1) * params.parPage;

  const [lignes, [{ total }]] = await Promise.all([
    getDb()
      .select({ ...getTableColumns(biensTable), photoPrincipaleId: photoPrincipaleIdSubquery })
      .from(biensTable)
      .where(conditions)
      .orderBy(desc(biensTable.creeLe), desc(biensTable.id))
      .limit(params.parPage)
      .offset(offset),
    getDb().select({ total: count() }).from(biensTable).where(conditions),
  ]);

  return { lignes: lignes.map(ligneVersBienAvecPhoto), total };
}

// Suit le même état global que listerBiens() : si au moins un bien réel existe, le repli mock
// est désactivé même pour un lookup par id direct (ex. "bien-001" dans une URL) — pour ne jamais
// réintroduire silencieusement un bien fictif dans une session déjà passée en réel. Seule
// exception : une panne d'accès à la base elle-même, où le repli reste le comportement le plus
// sûr (cohérent avec le reste de l'app).
export async function getBienById(id: string): Promise<Bien | undefined> {
  try {
    if (UUID_REGEX.test(id)) {
      const [ligne] = await getDb().select().from(biensTable).where(eq(biensTable.id, id)).limit(1);
      if (ligne) return ligneVersBien(ligne);
    }

    const [{ total }] = await getDb().select({ total: sql<number>`count(*)::int` }).from(biensTable);
    if (total > 0) return undefined;
  } catch (erreur) {
    console.error("[biens] lecture Postgres indisponible :", erreur);
    if (estProduction()) throw erreur;
    return getBienDemoById(id);
  }
  if (estProduction()) return undefined;
  return getBienDemoById(id);
}

export type NouveauBien = Omit<Bien, "id">;

// Insertion pure : la validation métier (surface > 0, prix >= 0, etc.) est de la responsabilité
// de l'appelant (Server Action), pas de ce repository. `executeur` optionnel (même principe que
// marquerOffreEnCours, ADR-019) : permet d'appeler cette fonction à l'intérieur d'une transaction
// ouverte ailleurs — voir prospectVendeurRepository.signerMandatProspectVendeur (ADR-027), qui
// crée le bien et pose le jalon de conversion dans une seule transaction atomique.
// ADR-054 — `workspaceId` est un paramètre OBLIGATOIRE, jamais une valeur que ce repository
// choisirait : il vient du contexte authentifié (`exigerWorkspaceCourant()`) ou du contexte
// d'exécution machine (`resoudreWorkspaceExecutionMachine()`). Aucun repli, aucun `?? "default"` —
// la migration 0033 a retiré le DEFAULT SQL précisément pour qu'un oubli échoue immédiatement au
// lieu d'être silencieusement rangé dans le workspace historique.
export async function creerBien(
  input: NouveauBien,
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<Bien> {
  const [ligne] = await executeur
    .insert(biensTable)
    .values({
      workspaceId,
      reference: input.reference,
      titre: input.titre,
      type: input.type,
      adresse: input.adresse,
      ville: input.ville,
      codePostal: input.codePostal,
      surface: input.surface,
      pieces: input.pieces,
      prix: input.prix,
      statutMandat: input.statutMandat,
      dateMandat: input.dateMandat,
      caracteristiques: input.caracteristiques,
      description: input.description,
      etage: input.etage ?? null,
      ascenseur: input.ascenseur ?? null,
      parking: input.parking ?? null,
      exterieur: input.exterieur ?? null,
      nomCopropriete: input.nomCopropriete ?? null,
      chargeHonoraires: input.chargeHonoraires ?? null,
      codeInseeCommune: input.codeInseeCommune ?? null,
    })
    .returning();
  return ligneVersBien(ligne);
}

// Update pur, même principe que creerBien : validation métier déjà faite par l'appelant.
// modifieLe est posé explicitement — Drizzle .defaultNow() ne s'applique qu'à l'insertion, une
// mise à jour ne le rafraîchit jamais automatiquement. Retourne undefined si id ne correspond à
// aucune ligne réelle (id mocké ou déjà supprimé) plutôt que de supposer qu'une ligne a été
// modifiée — l'appelant (Server Action) doit gérer ce cas explicitement, jamais un faux succès.
//
// ADR-060 §2 — LEGACY WRITE POLICY : dès qu'un mandat canonique existe pour ce bien, `date_mandat`
// et `statut_mandat` ne sont plus écrits, même si le payload les porte — le canonique fait foi (§1)
// et toute correction contractuelle passe par les writers Mandat. Jamais de dual-write. Un bien sans
// mandat canonique reste éditable comme avant.
// WORKSPACE_SCOPING_V1 (ADR-054) — le périmètre est DANS le `WHERE` de l'UPDATE, jamais une
// vérification faite à côté : un bien d'un autre workspace ne renvoie aucune ligne, donc l'appelant
// reçoit `undefined` exactement comme pour un id inexistant, et rien n'a été écrit entre-temps.
// C'est la seule forme qui ne laisse pas de fenêtre entre le contrôle et la mutation.
export async function modifierBien(
  id: string,
  input: NouveauBien,
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  // CAPTURE_DONNEES_V1 (ADR-071) — transaction (point de sauvegarde si l'appelant en a déjà ouvert
  // une) : le prix précédent est lu SOUS VERROU, puis la modification et la ligne d'historique sont
  // écrites ensemble. Sans verrou, deux éditions concurrentes liraient le même « ancien prix ».
  return executeur.transaction(async (tx) => {
    const [avant] = await tx
      .select({ prix: biensTable.prix })
      .from(biensTable)
      .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
      .for("update");
    if (!avant) return undefined;
    const mandatLegacyFige = await existeMandatCanonique(id, tx);
    const [ligne] = await tx
      .update(biensTable)
      .set({
        reference: input.reference,
        titre: input.titre,
        type: input.type,
        adresse: input.adresse,
        ville: input.ville,
        codePostal: input.codePostal,
        surface: input.surface,
        pieces: input.pieces,
        prix: input.prix,
        ...(mandatLegacyFige ? {} : { statutMandat: input.statutMandat, dateMandat: input.dateMandat }),
        caracteristiques: input.caracteristiques,
        description: input.description,
        etage: input.etage ?? null,
        ascenseur: input.ascenseur ?? null,
        parking: input.parking ?? null,
        exterieur: input.exterieur ?? null,
        nomCopropriete: input.nomCopropriete ?? null,
        chargeHonoraires: input.chargeHonoraires ?? null,
        // Toujours écrit explicitement, jamais omis : si input.codeInseeCommune est undefined (échec
        // de résolution IGN au moment de l'édition), la ligne DOIT repasser à NULL — un ancien
        // citycode associé à une adresse désormais différente serait plus dangereux qu'une donnée
        // inconnue (ADR-035, section 6). Ne jamais transformer ce SET en update partiel qui
        // laisserait l'ancienne valeur en base.
        codeInseeCommune: input.codeInseeCommune ?? null,
        modifieLe: new Date(),
      })
      .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
      .returning();
    if (!ligne) return undefined;
    if (ligne.prix !== avant.prix) {
      await tx.insert(historiquePrixBienTable).values({
        bienId: id,
        ancienPrix: avant.prix,
        nouveauPrix: ligne.prix,
      });
    }
    return ligneVersBien(ligne);
  });
}

// WORKSPACE_SCOPING_V1 — les six writers d'état ci-dessous portent tous le périmètre dans leur
// `WHERE` : 0 ligne touchée hors workspace, et l'appelant lit ce `undefined` comme un « introuvable ».
//
// Archivage/désarchivage : jamais un DELETE, uniquement archiveLe qui bascule. N'affecte aucune
// FK (notes_bien, comptes_rendus_visite) ni les colonnes text sans contrainte (actions,
// memoire_contextuelle) — un UPDATE ne déclenche jamais ON DELETE CASCADE.
export async function archiverBien(
  id: string,
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await executeur
    .update(biensTable)
    .set({ archiveLe: new Date() })
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .returning();
  return ligne ? ligneVersBien(ligne) : undefined;
}

export async function desarchiverBien(
  id: string,
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await executeur
    .update(biensTable)
    .set({ archiveLe: null })
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .returning();
  return ligne ? ligneVersBien(ligne) : undefined;
}

// Jalons du statut commercial (ADR-014) : insertion pure, aucune garde métier interne — la
// validation (compromis non actif pour retirerOffre, bien non archivé) est de la responsabilité
// de la Server Action appelante, même séparation que archiverBien/desarchiverBien.
// `executeur` optionnel : permet d'appeler cette fonction à l'intérieur d'une transaction ouverte
// ailleurs (voir offreRepository.enregistrerOffreAvecLiensEtJalon, ADR-019).
export async function marquerOffreEnCours(
  id: string,
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await executeur
    .update(biensTable)
    .set({ offreEnCoursLe: new Date() })
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .returning();
  return ligne ? ligneVersBien(ligne) : undefined;
}

export async function retirerOffre(id: string, workspaceId: string): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await getDb()
    .update(biensTable)
    .set({ offreEnCoursLe: null })
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .returning();
  return ligne ? ligneVersBien(ligne) : undefined;
}

// `executeur` optionnel (ADR-032) : permet de poser ce jalon dans la même transaction que
// `compromisRepository.enregistrerCompromis` et l'émission de l'événement `compromis_signe`
// (voir `ajouterCompromisAction`, désormais transactionnel).
export async function marquerCompromisSigne(
  id: string,
  workspaceId: string,
  executeur: Executeur = getDb()
): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await executeur
    .update(biensTable)
    .set({ compromisSigneLe: new Date() })
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .returning();
  return ligne ? ligneVersBien(ligne) : undefined;
}

export async function annulerCompromis(id: string, workspaceId: string): Promise<Bien | undefined> {
  if (!UUID_REGEX.test(id)) return undefined;
  const [ligne] = await getDb()
    .update(biensTable)
    .set({ compromisSigneLe: null })
    .where(and(eq(biensTable.id, id), eq(biensTable.workspaceId, workspaceId)))
    .returning();
  return ligne ? ligneVersBien(ligne) : undefined;
}
