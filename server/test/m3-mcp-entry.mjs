import { readConfig } from "../src/hosted/config.mjs";
import { startHosted } from "../src/hosted/main.mjs";

const config = readConfig();
const endpoint = process.env.COCRAFT_TEST_MCP_ENDPOINT;
await startHosted(config, console.log, { mcpNetwork: {
  parseEndpoint: value => {
    if (value !== endpoint) throw new Error("fixture endpoint");
    return value;
  },
  fetch, close() {},
} });
