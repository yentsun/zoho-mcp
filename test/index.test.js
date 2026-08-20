import { test } from "node:test";
import assert from "node:assert/strict";
import {
    htmlToText,
    ListMessagesSchema,
    GetMessageSchema,
    SendEmailSchema,
    TrashMessageSchema,
} from "../index.js";

test("htmlToText strips tags and decodes entities", () => {
    assert.equal(
        htmlToText("<p>Hello<br>World</p> &amp; goodbye"),
        "Hello\nWorld\n& goodbye"
    );
    assert.equal(htmlToText("&#x41;&#x42;"), "AB");
});

test("htmlToText strips style and script blocks", () => {
    assert.equal(
        htmlToText("<style>.x{}</style><p>Hi</p><script>alert(1)</script>"),
        "Hi"
    );
});

test("ListMessagesSchema defaults", () => {
    const parsed = ListMessagesSchema.parse({});
    assert.equal(parsed.limit, 25);
    assert.equal(parsed.start, 0);
    assert.equal(parsed.folderId, undefined);
});

test("ListMessagesSchema enforces limit bounds", () => {
    assert.throws(() => ListMessagesSchema.parse({ limit: 0 }));
    assert.throws(() => ListMessagesSchema.parse({ limit: 201 }));
});

test("GetMessageSchema requires folderId", () => {
    assert.throws(() => GetMessageSchema.parse({ messageId: "x" }));
    assert.equal(
        GetMessageSchema.parse({ messageId: "x", folderId: "f" }).folderId,
        "f"
    );
});

test("SendEmailSchema requires to/subject/body", () => {
    assert.throws(() => SendEmailSchema.parse({}));
    const parsed = SendEmailSchema.parse({
        to: "a@example.com",
        subject: "Hi",
        body: "body",
    });
    assert.equal(parsed.cc, undefined);
});

test("TrashMessageSchema requires folderId", () => {
    assert.throws(() => TrashMessageSchema.parse({ messageId: "x" }));
});
