import { afterAll, describe, expect, it, vi } from "vitest";

// CAPTURE_DONNEES_V1 (ADR-071) — champs structurés du compte rendu (objections, suite) : ce que
// l'action accepte, ce qu'elle écarte, et ce que la base refuse même si un appelant contourne
// l'action. Mocks de session et de périmètre : mêmes raisons que enregistrerCompteRenduVisite.test.ts.
vi.mock("@/lib/auth/sessionAtlas", () => ({
  exigerSessionAtlas: vi.fn().mockResolvedValue({ sub: "test-sub", email: "conseiller@example.com" }),
}));
vi.mock("@/lib/auth/workspaceCourant", () => ({
  exigerWorkspaceCourant: vi.fn().mockResolvedValue("default"),
}));

import { eq, inArray } from "drizzle-orm";
import { WORKSPACE_TEST } from "@/db/workspaceDeTest";

process.env.DATABASE_URL ??= "postgresql://atlas:atlas@localhost:5432/atlas";

const { getDb } = await import("@/db/client");
const {
  biens: biensTable,
  acquereurs: acquereursTable,
  evenementsMetier,
  executionsAutomatisation,
  comptesRendusVisite,
} = await import("@/db/schema");
const { creerBien } = await import("@/lib/bienRepository");
const { creerAcquereur } = await import("@/lib/clientRepository");
const { listerComptesRendusPourBien, enregistrerCompteRenduVisite } = await import("@/lib/compteRenduVisiteRepository");
const { enregistrerCompteRenduVisiteAction } = await import("./enregistrerCompteRenduVisite");
const { materialiserVisite } = await import("@/lib/visiteRepository");

const idsBiensCrees: string[] = [];
const idsAcquereursCrees: string[] = [];

afterAll(async () => {
  // Même ordre de purge que enregistrerCompteRenduVisite.test.ts : le journal d'événements
  // référence les comptes rendus en NO ACTION.
  if (idsBiensCrees.length > 0) {
    const idsComptesRendus = (
      await getDb().select({ id: comptesRendusVisite.id }).from(comptesRendusVisite).where(inArray(comptesRendusVisite.bienId, idsBiensCrees))
    ).map((c) => c.id);
    if (idsComptesRendus.length > 0) {
      const idsEvenements = (
        await getDb().select({ id: evenementsMetier.id }).from(evenementsMetier).where(inArray(evenementsMetier.compteRenduVisiteId, idsComptesRendus))
      ).map((e) => e.id);
      if (idsEvenements.length > 0) {
        await getDb().delete(executionsAutomatisation).where(inArray(executionsAutomatisation.evenementId, idsEvenements));
        await getDb().delete(evenementsMetier).where(inArray(evenementsMetier.id, idsEvenements));
      }
    }
  }
  for (const id of idsBiensCrees) await getDb().delete(biensTable).where(eq(biensTable.id, id));
  for (const id of idsAcquereursCrees) await getDb().delete(acquereursTable).where(eq(acquereursTable.id, id));
});

async function unCouple(suffixe: string) {
  const bien = await creerBien(
    {
      reference: `[test réel] CR-STRUCT-${suffixe}`,
      titre: "Bien de test",
      type: "appartement",
      adresse: "1 rue du Test",
      ville: "Testville",
      codePostal: "00000",
      surface: 50,
      pieces: 2,
      prix: 300000,
      statutMandat: "actif",
      dateMandat: "2026-01-01",
      caracteristiques: [],
      description: "",
    },
    WORKSPACE_TEST
  );
  idsBiensCrees.push(bien.id);
  const acquereur = await creerAcquereur(
    {
      prenom: "Test",
      nom: `[test réel] CR-STRUCT-${suffixe}`,
      email: "test-réel@example.com",
      telephone: "0600000000",
      budgetMin: 200000,
      budgetMax: 400000,
      criteres: [],
      stadeProjet: "decouverte",
      notes: "",
      datePremiereContact: "2026-01-01",
    },
    WORKSPACE_TEST
  );
  idsAcquereursCrees.push(acquereur.id);
  const resultat = await materialiserVisite(
    { bienId: bien.id, acquereurId: acquereur.id, datePrevue: "2026-11-20", rendezVousCalendarId: `gcal-struct-${bien.id}` },
    WORKSPACE_TEST
  );
  if (resultat.statut !== "creee") throw new Error("création de visite attendue");
  return { bien, acquereur, visite: resultat.visite };
}

function formulaire(champs: Record<string, string>, objections: string[] = []): FormData {
  const fd = new FormData();
  for (const [cle, valeur] of Object.entries(champs)) fd.set(cle, valeur);
  for (const objection of objections) fd.append("objections", objection);
  return fd;
}

describe("enregistrerCompteRenduVisiteAction — champs structurés (ADR-071)", () => {
  it("enregistre objections et suite, dédoublonnées et dans l'ordre canonique", async () => {
    const { bien, acquereur, visite } = await unCouple("COMPLET");
    await enregistrerCompteRenduVisiteAction(
      formulaire(
        {
          bienId: bien.id,
          acquereurId: acquereur.id,
          visiteId: visite.id,
          dateVisite: "2026-11-20",
          retour: "Trop cher pour les travaux à prévoir",
          interet: "a_reflechir",
          suite: "a_relancer",
        },
        ["travaux", "prix", "travaux"]
      )
    ).catch(() => {});

    const [compteRendu] = await listerComptesRendusPourBien(bien.id, WORKSPACE_TEST);
    expect(compteRendu.objections).toEqual(["prix", "travaux"]);
    expect(compteRendu.suite).toBe("a_relancer");
  });

  it("écarte une objection ou une suite hors vocabulaire sans refuser le compte rendu", async () => {
    const { bien, acquereur, visite } = await unCouple("HORS-LISTE");
    await enregistrerCompteRenduVisiteAction(
      formulaire(
        {
          bienId: bien.id,
          acquereurId: acquereur.id,
          visiteId: visite.id,
          dateVisite: "2026-11-20",
          retour: "Retour libre",
          interet: "interesse",
          suite: "peut-etre",
        },
        ["prix", "odeur"]
      )
    ).catch(() => {});

    const [compteRendu] = await listerComptesRendusPourBien(bien.id, WORKSPACE_TEST);
    expect(compteRendu.retour).toBe("Retour libre");
    expect(compteRendu.objections).toEqual(["prix"]);
    expect(compteRendu.suite).toBeUndefined();
  });

  it("sans champ structuré : compte rendu valide, aucune objection, aucune suite", async () => {
    const { bien, acquereur, visite } = await unCouple("VIDE");
    await enregistrerCompteRenduVisiteAction(
      formulaire({
        bienId: bien.id,
        acquereurId: acquereur.id,
        visiteId: visite.id,
        dateVisite: "2026-11-20",
        retour: "Rien de particulier",
        interet: "inconnu",
      })
    ).catch(() => {});

    const [compteRendu] = await listerComptesRendusPourBien(bien.id, WORKSPACE_TEST);
    expect(compteRendu.objections).toEqual([]);
    expect(compteRendu.suite).toBeUndefined();
  });

  it("la base refuse une valeur hors vocabulaire même si l'action est contournée", async () => {
    const { bien, acquereur } = await unCouple("CHECK");
    await expect(
      getDb().insert(comptesRendusVisite).values({
        bienId: bien.id,
        acquereurId: acquereur.id,
        dateVisite: "2026-11-20",
        retour: "Contournement",
        objections: ["odeur"],
      })
    ).rejects.toThrow();
    await expect(
      getDb().insert(comptesRendusVisite).values({
        bienId: bien.id,
        acquereurId: acquereur.id,
        dateVisite: "2026-11-20",
        retour: "Contournement",
        suite: "peut-etre",
      })
    ).rejects.toThrow();
    // Le chemin normal du repository, lui, passe.
    const cr = await enregistrerCompteRenduVisite({
      bienId: bien.id,
      acquereurId: acquereur.id,
      dateVisite: "2026-11-20",
      retour: "Chemin normal",
      interet: "interesse",
      objections: ["bruit"],
      suite: "offre",
    });
    expect(cr).toMatchObject({ objections: ["bruit"], suite: "offre" });
  });
});
