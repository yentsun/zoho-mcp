#!/usr/bin/env node

// Zoho Mail MCP server. Mirrors yt-gmail-mcp's structure: schemas and the
// execute-tool factory are exported for unit tests; main() only runs when the
// file is executed directly.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";


const CONFIG_DIR =
    process.env.ZOHO_MCP_CONFIG_DIR || path.join(os.homedir(), ".yt-zoho-mcp");
const CREDENTIALS_PATH = path.join(CONFIG_DIR, "credentials.json");

const ZOHO_API_BASE = "https://mail.zoho.com";
const ZOHO_TOKEN_URL = "https://accounts.zoho.com/oauth/v2/token";


function loadCreds(credentialsPath = CREDENTIALS_PATH) {
    if (!fs.existsSync(credentialsPath)) {
        throw new Error(
            `Credentials file not found at ${credentialsPath}. Create it with keys: clientId, clientSecret, refreshToken, accountId, email (see README.md).`
        );
    }
    // Strip a UTF-8 BOM (Windows editors/PowerShell add one) so JSON.parse succeeds.
    const raw = fs.readFileSync(credentialsPath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
}

function saveCreds(creds, credentialsPath = CREDENTIALS_PATH) {
    fs.writeFileSync(credentialsPath, JSON.stringify(creds, null, 2), "utf8");
}

function createHttpClient(credsRef, { credentialsPath = CREDENTIALS_PATH } = {}) {
    const refreshAccessToken = async () => {
        const params = new URLSearchParams({
            grant_type: "refresh_token",
            client_id: credsRef.clientId,
            client_secret: credsRef.clientSecret,
            refresh_token: credsRef.refreshToken,
        });
        const res = await fetch(`${ZOHO_TOKEN_URL}?${params}`, { method: "POST" });
        const data = await res.json();
        if (!data.access_token) {
            throw new Error(`Token refresh failed: ${JSON.stringify(data)}`);
        }
        credsRef.accessToken = data.access_token;
        saveCreds(credsRef, credentialsPath);
        return credsRef.accessToken;
    };

    const zohoRequest = async (method, url, body, retry = true) => {
        if (!credsRef.accessToken) await refreshAccessToken();
        const opts = {
            method,
            headers: {
                Authorization: `Zoho-oauthtoken ${credsRef.accessToken}`,
                "Content-Type": "application/json",
            },
        };
        if (body) opts.body = JSON.stringify(body);
        const res = await fetch(url, opts);
        if (res.status === 401 && retry) {
            await refreshAccessToken();
            return zohoRequest(method, url, body, false);
        }
        const text = await res.text();
        let data;
        try { data = JSON.parse(text); } catch { data = { raw: text }; }
        if (res.status >= 400) {
            throw new Error(`Zoho API ${res.status}: ${text}`);
        }
        return data;
    };

    const zohoGet = async (pathname, params = {}) => {
        const url = new URL(`${ZOHO_API_BASE}${pathname}`);
        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
        return zohoRequest("GET", url.toString(), null);
    };

    const zohoPost = async (pathname, body) => {
        return zohoRequest("POST", `${ZOHO_API_BASE}${pathname}`, body);
    };

    return { zohoGet, zohoPost, zohoRequest, refreshAccessToken };
}

function htmlToText(html) {
    return html
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/<\s*br\s*\/?\s*>/gi, "\n")
        .replace(/<\/(p|div|tr|h[1-6]|li|ul|ol|table)>/gi, "\n")
        .replace(/<\/(td|th)>/gi, "\t")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#(\d+);/g, (_, c) => String.fromCharCode(parseInt(c, 10)))
        .replace(/&#x([0-9a-f]+);/gi, (_, c) => String.fromCharCode(parseInt(c, 16)))
        .replace(/[ \t]+/g, " ")
        .replace(/\n[ \t]+/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

// ── Schemas ─────────────────────────────────────────────────────────────────

const ListMessagesSchema = z.object({
    folderId: z.string().optional().describe(
        "Folder ID to list. Defaults to inbox. Get folder IDs via list_folders."
    ),
    limit: z.number().int().min(1).max(200).optional().default(25),
    start: z.number().int().min(0).optional().default(0),
    searchKey: z.string().optional().describe(
        "Search term — searches subject, from, body snippet."
    ),
});

const GetMessageSchema = z.object({
    messageId: z.string(),
    folderId: z.string().describe(
        "Folder ID the message lives in. Available in list_messages output."
    ),
});

const SendEmailSchema = z.object({
    to: z.string().describe("Recipient email address (single address)."),
    subject: z.string(),
    body: z.string().describe("Plain-text body."),
    htmlBody: z.string().optional().describe("HTML body (optional; overrides plain-text if set)."),
    cc: z.string().optional(),
    bcc: z.string().optional(),
});

const ListFoldersSchema = z.object({});

const TrashMessageSchema = z.object({
    messageId: z.string(),
    folderId: z.string().describe(
        "Folder ID the message lives in. Available in list_messages output."
    ),
});

// ── Tool definitions ─────────────────────────────────────────────────────────

const TOOLS = [
    {
        name: "list_messages",
        description:
            "List messages in a Zoho Mail folder (default: inbox). Returns id, folderId, subject, from, date, snippet, unread flag. Pass folderId from list_folders to read non-inbox folders.",
        inputSchema: zodToJsonSchema(ListMessagesSchema),
    },
    {
        name: "get_message",
        description:
            "Fetch the full body of a Zoho Mail message. Requires messageId and folderId (both available from list_messages output).",
        inputSchema: zodToJsonSchema(GetMessageSchema),
    },
    {
        name: "send_email",
        description:
            "Send an email via the Zoho Mail REST API.",
        inputSchema: zodToJsonSchema(SendEmailSchema),
    },
    {
        name: "list_folders",
        description:
            "List all Zoho Mail folders (inbox, sent, drafts, custom). Returns folderId values needed by list_messages and get_message.",
        inputSchema: zodToJsonSchema(ListFoldersSchema),
    },
    {
        name: "trash_message",
        description:
            "Move a Zoho Mail message to Trash. Requires messageId and folderId (both available from list_messages output).",
        inputSchema: zodToJsonSchema(TrashMessageSchema),
    },
];

// ── Execute factory (exported for tests) ─────────────────────────────────────

function createExecuteToolCall({ zohoGet, zohoPost, zohoRequest, accountId, email }) {
    return async function executeToolCall(name, args) {
        switch (name) {
            case "list_messages": {
                const a = ListMessagesSchema.parse(args);
                const params = { limit: a.limit, start: a.start };
                if (a.searchKey) params.searchKey = a.searchKey;

                let data;
                if (a.folderId) {
                    data = await zohoGet(
                        `/api/accounts/${accountId}/folders/${a.folderId}/messages/view`,
                        params
                    );
                } else {
                    data = await zohoGet(
                        `/api/accounts/${accountId}/messages/view`,
                        params
                    );
                }

                const messages = (data.data || []).map((m) => ({
                    messageId: m.messageId,
                    folderId: m.folderId,
                    subject: m.subject,
                    from: m.fromAddress,
                    date: m.receivedTime || m.sentDateInGMT,
                    snippet: m.summary,
                    unread: !m.isRead,
                }));

                return {
                    content: [{ type: "text", text: JSON.stringify({ messages, total: data.data?.length ?? 0 }, null, 2) }],
                };
            }

            case "get_message": {
                const a = GetMessageSchema.parse(args);
                const data = await zohoGet(
                    `/api/accounts/${accountId}/folders/${a.folderId}/messages/${a.messageId}/content`
                );
                const raw = data.data?.content ?? "";
                const isHtml = raw.trimStart().startsWith("<");
                const body = isHtml ? htmlToText(raw) : raw;
                return {
                    content: [{ type: "text", text: JSON.stringify({ messageId: a.messageId, body }, null, 2) }],
                };
            }

            case "send_email": {
                const a = SendEmailSchema.parse(args);
                const payload = {
                    fromAddress: email,
                    toAddress: a.to,
                    subject: a.subject,
                    content: a.htmlBody ?? a.body,
                    mailFormat: a.htmlBody ? "html" : "plaintext",
                };
                if (a.cc) payload.ccAddress = a.cc;
                if (a.bcc) payload.bccAddress = a.bcc;
                const data = await zohoPost(`/api/accounts/${accountId}/messages`, payload);
                return {
                    content: [{ type: "text", text: `Email sent. Response: ${JSON.stringify(data.data ?? data)}` }],
                };
            }

            case "trash_message": {
                const a = TrashMessageSchema.parse(args);
                await zohoRequest(
                    "DELETE",
                    `${ZOHO_API_BASE}/api/accounts/${accountId}/folders/${a.folderId}/messages/${a.messageId}`,
                    null
                );
                return {
                    content: [{ type: "text", text: `Message ${a.messageId} moved to Trash.` }],
                };
            }

            case "list_folders": {
                const data = await zohoGet(`/api/accounts/${accountId}/folders`);
                const folders = (data.data || []).map((f) => ({
                    folderId: f.folderId,
                    name: f.folderName,
                    type: f.folderType,
                    unreadCount: f.unreadCount,
                    messageCount: f.messageCount,
                }));
                return {
                    content: [{ type: "text", text: JSON.stringify(folders, null, 2) }],
                };
            }

            default:
                throw new Error(`Unknown tool: ${name}`);
        }
    };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
    let creds;
    try {
        creds = loadCreds();
    } catch (e) {
        console.error(`Error: ${e.message}`);
        process.exit(1);
    }

    const { zohoGet, zohoPost, zohoRequest } = createHttpClient(creds);

    const server = new Server(
        { name: "yt-zoho-mcp", version: "0.1.0" },
        {
            capabilities: { tools: {} },
            instructions:
                "MCP server for Zoho Mail. Read/write email with list_messages, get_message, send_email; manage folders with list_folders; remove messages with trash_message.",
        }
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

    const executeToolCall = createExecuteToolCall({
        zohoGet,
        zohoPost,
        zohoRequest,
        accountId: creds.accountId,
        email: creds.email,
    });

    server.setRequestHandler(CallToolRequestSchema, async (req) => {
        const { name, arguments: args } = req.params;
        try {
            return await executeToolCall(name, args);
        } catch (e) {
            return {
                content: [{ type: "text", text: `Error: ${e.message}` }],
                isError: true,
            };
        }
    });

    const transport = new StdioServerTransport();
    await server.connect(transport);
}

const isMain =
    process.argv[1] &&
    fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
    main().catch((e) => {
        console.error("Fatal:", e);
        process.exit(1);
    });
}

export {
    htmlToText,
    createExecuteToolCall,
    createHttpClient,
    loadCreds,
    saveCreds,
    ListMessagesSchema,
    GetMessageSchema,
    SendEmailSchema,
    ListFoldersSchema,
    TrashMessageSchema,
};
