import { coCraftEnv } from "./shared/env.mjs";

if (process.argv[2] === "admin") await (await import("./hosted/cli.mjs")).runAdmin();
else if (coCraftEnv().COCRAFT_MODE === "hosted") await (await import("./hosted/main.mjs")).runHosted();
else await import("./local/main.mjs");
