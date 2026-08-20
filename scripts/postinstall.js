#!/usr/bin/env node

// Creates the per-user config directory (~/.yt-zoho-mcp, matching the npm
// package name) so the server can write/read credentials.json there.
// Runs automatically on `npm install`/`npm i -g` via the postinstall hook.

import fs from "fs";
import os from "os";
import path from "path";

const CONFIG_DIR =
    process.env.ZOHO_MCP_CONFIG_DIR || path.join(os.homedir(), ".yt-zoho-mcp");

fs.mkdirSync(CONFIG_DIR, { recursive: true });
