if (process.env.WE_FAMILY_MODE === "hosted") await (await import("./hosted/main.mjs")).runHosted();
else await import("./local/main.mjs");
