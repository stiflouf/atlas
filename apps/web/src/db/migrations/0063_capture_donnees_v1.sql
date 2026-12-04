CREATE TABLE "historique_prix_bien" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bien_id" uuid NOT NULL,
	"ancien_prix" integer NOT NULL,
	"nouveau_prix" integer NOT NULL,
	"modifie_le" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "historique_prix_bien_changement_effectif_check" CHECK ("historique_prix_bien"."ancien_prix" <> "historique_prix_bien"."nouveau_prix")
);
--> statement-breakpoint
ALTER TABLE "acquereurs" ADD COLUMN "bien_a_vendre" boolean;--> statement-breakpoint
ALTER TABLE "comptes_rendus_visite" ADD COLUMN "objections" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "comptes_rendus_visite" ADD COLUMN "suite" text;--> statement-breakpoint
ALTER TABLE "mandats" ADD COLUMN "cause_resiliation" text;--> statement-breakpoint
ALTER TABLE "historique_prix_bien" ADD CONSTRAINT "historique_prix_bien_bien_id_biens_id_fk" FOREIGN KEY ("bien_id") REFERENCES "public"."biens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "historique_prix_bien_bien_idx" ON "historique_prix_bien" USING btree ("bien_id","modifie_le");--> statement-breakpoint
ALTER TABLE "comptes_rendus_visite" ADD CONSTRAINT "comptes_rendus_visite_objections_check" CHECK ("comptes_rendus_visite"."objections" <@ ARRAY['prix','travaux','luminosite','emplacement','surface','agencement','bruit','autre']::text[]);--> statement-breakpoint
ALTER TABLE "comptes_rendus_visite" ADD CONSTRAINT "comptes_rendus_visite_suite_check" CHECK ("comptes_rendus_visite"."suite" IS NULL OR "comptes_rendus_visite"."suite" IN ('seconde_visite','offre','a_relancer','sans_suite'));--> statement-breakpoint
ALTER TABLE "mandats" ADD CONSTRAINT "mandats_cause_resiliation_check" CHECK ("mandats"."cause_resiliation" IS NULL OR ("mandats"."resilie_le" IS NOT NULL AND "mandats"."cause_resiliation" IN ('retire_par_vendeur','vendu_par_concurrent','vendu_par_vendeur','projet_abandonne','autre')));