CREATE TABLE "example_board_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"board_id" text NOT NULL,
	"body" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "example_board_notes_board_id_idx" ON "example_board_notes" USING btree ("board_id");