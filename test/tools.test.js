import { test } from "node:test";
import assert from "node:assert/strict";
import { createExecuteToolCall } from "../index.js";

function deps(overrides = {}) {
    const d = {
        accountId: "acc1",
        email: "me@example.com",
        zohoGet: async () => ({ data: [] }),
        zohoPost: async () => ({ data: {} }),
        zohoRequest: async () => ({ data: {} }),
    };
    Object.assign(d, overrides);
    return d;
}

function text(result) {
    return result.content[0].text;
}

test("list_messages calls account endpoint by default", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async (path, params) => {
                captured = { path, params };
                return { data: [] };
            },
        })
    );
    await exec("list_messages", {});
    assert.equal(captured.path, "/api/accounts/acc1/messages/view");
    assert.equal(captured.params.limit, 25);
    assert.equal(captured.params.start, 0);
});

test("list_messages uses folder endpoint when folderId given", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async (path, params) => {
                captured = { path, params };
                return { data: [] };
            },
        })
    );
    await exec("list_messages", { folderId: "inbox" });
    assert.equal(captured.path, "/api/accounts/acc1/folders/inbox/messages/view");
});

test("list_messages forwards searchKey", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async (path, params) => {
                captured = params;
                return { data: [] };
            },
        })
    );
    await exec("list_messages", { searchKey: "invoice" });
    assert.equal(captured.searchKey, "invoice");
});

test("list_messages maps message fields including unread", async () => {
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async () => ({
                data: [
                    {
                        messageId: "m1",
                        folderId: "f1",
                        subject: "Hello",
                        fromAddress: "a@b.com",
                        summary: "snip",
                        isRead: false,
                    },
                ],
            }),
        })
    );
    const result = await exec("list_messages", {});
    const parsed = JSON.parse(text(result));
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].messageId, "m1");
    assert.equal(parsed.messages[0].from, "a@b.com");
    assert.equal(parsed.messages[0].unread, true);
    assert.equal(parsed.total, 1);
});

test("get_message converts HTML body to text", async () => {
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async () => ({ data: { content: "<p>Hi</p>" } }),
        })
    );
    const result = await exec("get_message", { messageId: "m1", folderId: "f1" });
    assert.equal(JSON.parse(text(result)).body, "Hi");
});

test("get_message passes plain text through", async () => {
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async () => ({ data: { content: "plain body" } }),
        })
    );
    const result = await exec("get_message", { messageId: "m1", folderId: "f1" });
    assert.equal(JSON.parse(text(result)).body, "plain body");
});

test("send_email builds payload with plain text", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoPost: async (path, body) => {
                captured = { path, body };
                return { data: {} };
            },
        })
    );
    await exec("send_email", {
        to: "b@c.com",
        subject: "Hi",
        body: "hello",
    });
    assert.equal(captured.path, "/api/accounts/acc1/messages");
    assert.equal(captured.body.fromAddress, "me@example.com");
    assert.equal(captured.body.toAddress, "b@c.com");
    assert.equal(captured.body.content, "hello");
    assert.equal(captured.body.mailFormat, "plaintext");
});

test("send_email uses html body and format when htmlBody given", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoPost: async (path, body) => {
                captured = body;
                return { data: {} };
            },
        })
    );
    await exec("send_email", {
        to: "b@c.com",
        subject: "Hi",
        body: "plain",
        htmlBody: "<b>bold</b>",
    });
    assert.equal(captured.content, "<b>bold</b>");
    assert.equal(captured.mailFormat, "html");
});

test("send_email forwards cc and bcc", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoPost: async (path, body) => {
                captured = body;
                return { data: {} };
            },
        })
    );
    await exec("send_email", {
        to: "b@c.com",
        subject: "Hi",
        body: "hello",
        cc: "cc@c.com",
        bcc: "bcc@c.com",
    });
    assert.equal(captured.ccAddress, "cc@c.com");
    assert.equal(captured.bccAddress, "bcc@c.com");
});

test("trash_message issues DELETE for the message", async () => {
    let captured;
    const exec = createExecuteToolCall(
        deps({
            zohoRequest: async (method, url) => {
                captured = { method, url };
                return { data: {} };
            },
        })
    );
    const result = await exec("trash_message", { messageId: "m1", folderId: "f1" });
    assert.equal(captured.method, "DELETE");
    assert.equal(
        captured.url,
        "https://mail.zoho.com/api/accounts/acc1/folders/f1/messages/m1"
    );
    assert.match(text(result), /moved to Trash/);
});

test("list_folders maps folder fields", async () => {
    const exec = createExecuteToolCall(
        deps({
            zohoGet: async () => ({
                data: [
                    {
                        folderId: "inbox",
                        folderName: "Inbox",
                        folderType: "inbox",
                        unreadCount: 3,
                        messageCount: 10,
                    },
                ],
            }),
        })
    );
    const result = await exec("list_folders", {});
    const parsed = JSON.parse(text(result));
    assert.equal(parsed[0].folderId, "inbox");
    assert.equal(parsed[0].name, "Inbox");
    assert.equal(parsed[0].unreadCount, 3);
});

test("unknown tool throws", async () => {
    const exec = createExecuteToolCall(deps());
    await assert.rejects(() => exec("nope", {}), /Unknown tool: nope/);
});
