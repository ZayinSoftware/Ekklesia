CREATE TABLE "example_boards" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"parent_id" text
);
--> statement-breakpoint
CREATE INDEX "example_boards_parent_id_idx" ON "example_boards" USING btree ("parent_id");