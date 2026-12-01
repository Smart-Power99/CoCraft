if (process.argv[2] === "admin") await (await import("./hosted/cli.mjs")).runAdmin();
else if (process.env.WE_FAMILY_MODE === "hosted") await (await import("./hosted/main.mjs")).runHosted();
else await import("./local/main.mjs");
