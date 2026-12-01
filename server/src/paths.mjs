import { fileURLToPath } from "node:url";

// The entry directories (src and dist) are both directly under server/.
export const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
