CREATE TABLE "example_board_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"board_id" text NOT NULL,
	"account_id" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "example_board_members_board_account_idx" ON "example_board_members" USING btree ("board_id","account_id");--> statement-breakpoint
CREATE INDEX "example_board_members_account_id_idx" ON "example_board_members" USING btree ("account_id");