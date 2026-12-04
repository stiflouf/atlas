import {
  LABEL_OBJECTION,
  LABEL_SUITE_VISITE,
  OBJECTIONS,
  SUITES_VISITE,
} from "@/types/compteRenduVisite";

// CAPTURE_DONNEES_V1 (ADR-071) — champs structurés du compte rendu, partagés par les deux
// formulaires de saisie (fiche visite et page de préparation) : une seule définition, jamais deux
// listes qui divergent. Saisie en quelques secondes : cases à cocher et boutons radio, aucun champ
// obligatoire (un compte rendu sans objection ni suite reste valide).
export function ChampsCompteRenduStructure() {
  return (
    <>
      <fieldset>
        <legend className="text-[12px] font-medium text-text-2 mb-1 block">
          Objections exprimées (optionnel)
        </legend>
        <div className="flex flex-wrap gap-3">
          {OBJECTIONS.map((valeur) => (
            <label key={valeur} className="inline-flex items-center gap-1.5 text-[13px] text-text-1">
              <input type="checkbox" name="objections" value={valeur} />
              {LABEL_OBJECTION[valeur]}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="text-[12px] font-medium text-text-2 mb-1 block">
          Suite donnée par l'acquéreur (optionnel)
        </legend>
        <div className="flex flex-wrap gap-3">
          {SUITES_VISITE.map((valeur) => (
            <label key={valeur} className="inline-flex items-center gap-1.5 text-[13px] text-text-1">
              <input type="radio" name="suite" value={valeur} />
              {LABEL_SUITE_VISITE[valeur]}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

// Lecture seule : objections et suite d'un compte rendu existant. Ne rend rien quand aucune des
// deux n'est renseignée (comptes rendus antérieurs à ADR-071).
export function ResumeCompteRenduStructure({
  objections = [],
  suite,
}: {
  objections?: readonly (typeof OBJECTIONS)[number][];
  suite?: (typeof SUITES_VISITE)[number];
}) {
  if (objections.length === 0 && !suite) return null;
  return (
    <p className="text-[13px] text-text-3 mt-2">
      {objections.length > 0 && <>Objections : {objections.map((o) => LABEL_OBJECTION[o]).join(", ")}</>}
      {objections.length > 0 && suite && " · "}
      {suite && <>Suite : {LABEL_SUITE_VISITE[suite]}</>}
    </p>
  );
}
