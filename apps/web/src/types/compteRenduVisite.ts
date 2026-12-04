export type Interet = "interesse" | "a_reflechir" | "pas_interesse" | "inconnu";

export const LABEL_INTERET: Record<Interet, string> = {
  interesse: "Intéressé",
  a_reflechir: "À réfléchir",
  pas_interesse: "Pas intéressé",
  inconnu: "Intérêt non précisé",
};

// CAPTURE_DONNEES_V1 (ADR-071) — objections exprimées pendant la visite, en LISTE FERMÉE : c'est
// la condition pour qu'elles soient comptables (part des retours citant le prix, etc.). Le texte
// libre `retour` reste le seul endroit des nuances. L'ordre ci-dessous est l'ordre d'affichage.
export const OBJECTIONS = [
  "prix",
  "travaux",
  "luminosite",
  "emplacement",
  "surface",
  "agencement",
  "bruit",
  "autre",
] as const;

export type Objection = (typeof OBJECTIONS)[number];

export const LABEL_OBJECTION: Record<Objection, string> = {
  prix: "Prix",
  travaux: "Travaux",
  luminosite: "Luminosité",
  emplacement: "Emplacement",
  surface: "Surface",
  agencement: "Agencement",
  bruit: "Bruit",
  autre: "Autre",
};

// CAPTURE_DONNEES_V1 (ADR-071) — suite donnée par l'acquéreur, structurée. Distincte de
// `prochaineEtape` (texte libre de l'action du CONSEILLER, inchangé) : `suite` décrit la position
// de l'ACQUÉREUR à l'issue de la visite. Facultative : jamais inventée quand elle n'est pas connue.
export const SUITES_VISITE = ["seconde_visite", "offre", "a_relancer", "sans_suite"] as const;

export type SuiteVisite = (typeof SUITES_VISITE)[number];

export const LABEL_SUITE_VISITE: Record<SuiteVisite, string> = {
  seconde_visite: "Seconde visite",
  offre: "Va faire une offre",
  a_relancer: "À relancer",
  sans_suite: "Sans suite",
};

export function estObjection(valeur: unknown): valeur is Objection {
  return typeof valeur === "string" && (OBJECTIONS as readonly string[]).includes(valeur);
}

export function estSuiteVisite(valeur: unknown): valeur is SuiteVisite {
  return typeof valeur === "string" && (SUITES_VISITE as readonly string[]).includes(valeur);
}

// Normalisation unique (formulaire comme repository) : valeurs inconnues écartées, doublons
// retirés, ordre canonique de OBJECTIONS — deux saisies équivalentes produisent la même donnée.
export function normaliserObjections(valeurs: readonly unknown[]): Objection[] {
  const retenues = new Set(valeurs.filter(estObjection));
  return OBJECTIONS.filter((o) => retenues.has(o));
}

export type CompteRenduVisite = {
  id: string;
  bienId: string;
  acquereurId: string;
  // Visite Atlas d'origine (ADR-040) — absent pour tout compte rendu créé avant cette ADR (jamais
  // de backfill par proximité de date, voir docs/adr/040-cycle-vie-visite.md) ou si la visite n'a
  // pas pu être matérialisée (bien/acquéreur non réels au moment de la préparation).
  visiteId?: string;
  dateVisite: string;
  retour: string;
  interet: Interet;
  // ADR-071 — absent ou vide = aucune objection renseignée (tout compte rendu antérieur : jamais de
  // backfill depuis `retour`). Facultatif pour ne pas imposer le champ aux constructions existantes.
  objections?: Objection[];
  suite?: SuiteVisite;
  prochaineEtape?: string;
  creeLe: string;
};
