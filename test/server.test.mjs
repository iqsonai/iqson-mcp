// Starts the server as a real process, talks MCP to it over stdio, and points it at a small fake IQ Son API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "index.js");
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function fakeApi() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ url: req.url, auth: req.headers.authorization, client: req.headers["x-iqson-client"], body });
      const json = (code, obj) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (req.headers.authorization !== "Bearer iq-test") return json(401, { error: { message: "Unknown key." } });
      if (req.url === "/models") return json(200, { data: [{ id: "spark", name: "IQ Son Spark", tools: true, pricing: { input: 1, output: 2, currency: "USDT" } }] });
      if (req.url === "/wallet") return json(200, { currency: "USDT", balance: "12.5", depositUrl: "https://iqson.ai/wallet", allowance: null });
      if (req.url === "/chat/completions") {
        if (body.model === "broke") return json(402, { error: { message: "Not enough balance." } });
        return json(200, { model: body.model, choices: [{ message: { role: "assistant", content: `echo: ${body.messages.at(-1).content}` } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
      }
      if (req.url === "/images/generations") return json(200, { data: [{ b64_json: PNG, media_type: "image/png" }] });
      json(404, { error: { message: "no" } });
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}` })));
}

function client(env) {
  const child = spawn(process.execPath, [entry], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let buf = "";
  let next = 1;
  child.stdout.setEncoding("utf8").on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const tool = async (name, args = {}) => (await call("tools/call", { name, arguments: args })).result;
  return { call, tool, child, close: () => child.stdin.end() };
}

test("handshake, tool list and every API tool", async () => {
  const api = await fakeApi();
  const c = client({ IQSON_API_BASE: api.base, IQSON_API_KEY: "iq-test" });
  try {
    const init = await c.call("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    assert.equal(init.result.protocolVersion, "2025-03-26");
    assert.equal(init.result.serverInfo.name, "iqson");
    c.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    assert.deepEqual((await c.call("ping")).result, {});

    const tools = (await c.call("tools/list")).result.tools;
    assert.deepEqual(tools.map((t) => t.name), ["iqson_ask", "iqson_models", "iqson_wallet", "iqson_image", "iqson_code_task"]);
    for (const t of tools) assert.equal(t.inputSchema.type, "object");
    assert.equal(tools.at(-1).annotations.destructiveHint, true);

    assert.match((await c.tool("iqson_models")).content[0].text, /^spark: IQ Son Spark \(1 in \/ 2 out USDT per 1M tokens, tools\)$/);
    assert.match((await c.tool("iqson_wallet")).content[0].text, /Balance: 12\.5 USDT/);

    const ask = await c.tool("iqson_ask", { prompt: "hi", system: "be brief" });
    assert.match(ask.content[0].text, /^echo: hi\n\n\[spark: 3 tokens in, 4 out\]$/);
    const sent = api.seen.find((r) => r.url === "/chat/completions");
    assert.equal(sent.body.model, "spark");
    assert.equal(sent.body.stream, false);
    assert.deepEqual(sent.body.messages.map((m) => m.role), ["system", "user"]);
    assert.equal(sent.client, "coder-tools");

    const broke = await c.tool("iqson_ask", { prompt: "hi", model: "broke" });
    assert.equal(broke.isError, true);
    assert.match(broke.content[0].text, /wallet is empty/);
    assert.equal((await c.tool("iqson_ask", {})).isError, true);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iqson-mcp-"));
    const img = await c.tool("iqson_image", { prompt: "a cat", save_to: path.join(dir, "cat") });
    assert.equal(img.content[0].type, "image");
    assert.equal(img.content[0].mimeType, "image/png");
    assert.ok(fs.statSync(path.join(dir, "cat.png")).size > 20);
    assert.equal((await c.tool("iqson_image", { prompt: "a cat", save_to: path.join(dir, "cat") })).isError, true, "never overwrites a file");
    assert.equal((await c.tool("iqson_image", { prompt: "a cat", save_to: "cat.png" })).isError, true);
    fs.rmSync(dir, { recursive: true });

    assert.equal((await c.call("tools/call", { name: "nope" })).error.code, -32602);
    assert.equal((await c.call("no/such")).error.code, -32601);
  } finally {
    c.close();
    api.server.close();
  }
});

test("a wrong key and a missing key are explained, not thrown", async () => {
  const api = await fakeApi();
  const bad = client({ IQSON_API_BASE: api.base, IQSON_API_KEY: "iq-wrong" });
  const none = client({ IQSON_API_BASE: api.base, IQSON_API_KEY: "", USERPROFILE: os.tmpdir(), HOME: os.tmpdir() });
  try {
    const r = await bad.tool("iqson_wallet");
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /did not accept the key/);
    const n = await none.tool("iqson_models");
    assert.equal(n.isError, true);
    assert.match(n.content[0].text, /No IQ Son key/);
  } finally {
    bad.close();
    none.close();
    api.server.close();
  }
});

test("the coding task tool runs the terminal tool in the folder and reports its output", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "iqson-mcp-"));
  const fake = path.join(dir, "fake-cli.js");
  fs.writeFileSync(
    fake,
    `let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{console.log("\\x1b[32margs\\x1b[0m "+process.argv.slice(2).join(" "));console.log("task "+t);console.log("key "+process.env.IQSON_API_KEY);process.exit(t.includes("fail")?1:0)})`,
  );
  const c = client({ IQSON_API_KEY: "iq-test", IQSON_CLI: fake });
  try {
    const ok = await c.tool("iqson_code_task", { task: 'add "tests"; rm -rf x', cwd: dir, plan_only: true });
    assert.equal(ok.isError, undefined);
    assert.equal(ok.content[0].text, `args --print --cwd ${dir} --plan\ntask add "tests"; rm -rf x\nkey iq-test`);
    const failed = await c.tool("iqson_code_task", { task: "fail", cwd: dir });
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /exit 1/);
    assert.equal((await c.tool("iqson_code_task", { task: "x", cwd: "relative" })).isError, true);
    assert.equal((await c.tool("iqson_code_task", { task: "x", cwd: path.join(dir, "missing") })).isError, true);
  } finally {
    c.close();
    fs.rmSync(dir, { recursive: true });
  }
});
