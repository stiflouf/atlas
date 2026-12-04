import { afterAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { WORKSPACE_TEST } from "@/db/workspaceDeTest";

// CAPTURE_DONNEES_V1 (ADR-071) — historique des prix et « bien à vendre » de l'acquéreur, au niveau
// des repositories (les champs du compte rendu sont couverts côté action, voir
// actions/enregistrerCompteRenduVisite.structure.test.ts).
process.env.DATABASE_URL ??= "postgresql://atlas:atlas@localhost:5432/atlas";

const { getDb } = await import("@/db/client");
const { biens: biensTable, acquereurs: acquereursTable, historiquePrixBien, mandats: mandatsTable } = await import("@/db/schema");
const { creerBien, modifierBien } = await import("@/lib/bienRepository");
const { creerAcquereur, getAcquereurDuWorkspace } = await import("@/lib/clientRepository");
const { parseAcquereurFormData } = await import("@/lib/acquereurFormulaire");
const { creerMandat } = await import("@/lib/mandatRepository");

const idsBiensCrees: string[] = [];
const idsAcquereursCrees: string[] = [];

afterAll(async () => {
  for (const id of idsBiensCrees) {
    await getDb().delete(mandatsTable).where(eq(mandatsTable.bienId, id));
    await getDb().delete(biensTable).where(eq(biensTable.id, id));
  }
  for (const id of idsAcquereursCrees) await getDb().delete(acquereursTable).where(eq(acquereursTable.id, id));
});

const BIEN_DE_BASE = {
  titre: "Bien de test",
  type: "appartement" as const,
  adresse: "1 rue du Test",
  ville: "Testville",
  codePostal: "00000",
  surface: 50,
  pieces: 2,
  prix: 300000,
  statutMandat: "actif" as const,
  dateMandat: "2026-01-01",
  caracteristiques: [],
  description: "",
};

async function unBien(reference: string) {
  const bien = await creerBien({ ...BIEN_DE_BASE, reference }, WORKSPACE_TEST);
  idsBiensCrees.push(bien.id);
  return bien;
}

async function historique(bienId: string) {
  return getDb()
    .select({ ancienPrix: historiquePrixBien.ancienPrix, nouveauPrix: historiquePrixBien.nouveauPrix })
    .from(historiquePrixBien)
    .where(eq(historiquePrixBien.bienId, bienId))
    .orderBy(asc(historiquePrixBien.modifieLe));
}

describe("historique_prix_bien (ADR-071)", () => {
  it("une ligne par changement effectif de prix, aucune quand le prix ne change pas", async () => {
    const bien = await unBien("[test réel] PRIX-1");

    await modifierBien(bien.id, { ...BIEN_DE_BASE, reference: bien.reference, titre: "Titre modifié" }, WORKSPACE_TEST);
    expect(await historique(bien.id)).toEqual([]);

    await modifierBien(bien.id, { ...BIEN_DE_BASE, reference: bien.reference, prix: 289000 }, WORKSPACE_TEST);
    await modifierBien(bien.id, { ...BIEN_DE_BASE, reference: bien.reference, prix: 279000 }, WORKSPACE_TEST);
    expect(await historique(bien.id)).toEqual([
      { ancienPrix: 300000, nouveauPrix: 289000 },
      { ancienPrix: 289000, nouveauPrix: 279000 },
    ]);
  });

  it("hors périmètre : aucune modification, aucun historique", async () => {
    const bien = await unBien("[test réel] PRIX-2");
    const resultat = await modifierBien(bien.id, { ...BIEN_DE_BASE, reference: bien.reference, prix: 1 }, "workspace-inexistant");
    expect(resultat).toBeUndefined();
    expect(await historique(bien.id)).toEqual([]);
  });

  it("la base refuse une ligne qui ne change pas le prix", async () => {
    const bien = await unBien("[test réel] PRIX-3");
    await expect(
      getDb().insert(historiquePrixBien).values({ bienId: bien.id, ancienPrix: 300000, nouveauPrix: 300000 })
    ).rejects.toThrow();
  });
});

describe("acquéreur : bien à vendre (ADR-071)", () => {
  it("lecture du formulaire : oui, non, et vide = inconnu", () => {
    const base = {
      prenom: "Test",
      nom: "Test",
      email: "test@example.com",
      telephone: "0600000000",
      budgetMin: "200000",
      budgetMax: "400000",
      stadeProjet: "decouverte",
      datePremiereContact: "2026-01-01",
    };
    const lire = (valeur: string) => {
      const fd = new FormData();
      for (const [cle, v] of Object.entries({ ...base, bienAVendre: valeur })) fd.set(cle, v);
      return parseAcquereurFormData(fd).bienAVendre;
    };
    expect(lire("oui")).toBe(true);
    expect(lire("non")).toBe(false);
    expect(lire("")).toBeUndefined();
  });

  it("persisté à la création et relu", async () => {
    const acquereur = await creerAcquereur(
      {
        prenom: "Test",
        nom: "[test réel] BIEN-A-VENDRE",
        email: "test-réel@example.com",
        telephone: "0600000000",
        budgetMin: 200000,
        budgetMax: 400000,
        criteres: [],
        stadeProjet: "decouverte",
        notes: "",
        datePremiereContact: "2026-01-01",
        bienAVendre: true,
      },
      WORKSPACE_TEST
    );
    idsAcquereursCrees.push(acquereur.id);
    expect((await getAcquereurDuWorkspace(acquereur.id, WORKSPACE_TEST))?.bienAVendre).toBe(true);
  });
});

describe("mandats : cause de résiliation (ADR-071)", () => {
  it("la base refuse une cause sur un mandat non résilié, ou hors vocabulaire", async () => {
    const bien = await unBien("[test réel] CAUSE-1");
    const mandat = await creerMandat({ bienId: bien.id, dateDebut: "2026-01-15", type: "simple" });
    await expect(
      getDb().update(mandatsTable).set({ causeResiliation: "autre" }).where(eq(mandatsTable.id, mandat.id))
    ).rejects.toThrow();
    await expect(
      getDb()
        .update(mandatsTable)
        .set({ resilieLe: "2026-03-01", causeResiliation: "fatigue" })
        .where(eq(mandatsTable.id, mandat.id))
    ).rejects.toThrow();
  });
});
