CREATE TABLE "model_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"api" text NOT NULL,
	"base_url" text NOT NULL,
	"model" jsonb NOT NULL,
	"sealed_key" text
);
