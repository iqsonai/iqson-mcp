#!/usr/bin/env node
// IQ Son MCP server. Speaks the Model Context Protocol over stdio (one JSON message per line) and
// talks to https://iqson.ai/api/v1 with the user's own IQ Son key. No dependencies for the protocol;
// `iqson-coder` is used only by the coding-task tool.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const VERSION = "1.0.3";
const BASE = (process.env.IQSON_API_BASE || "https://iqson.ai/api/v1").replace(/\/+$/, "");
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const ASK_TIMEOUT_MS = 180_000;
const TASK_TIMEOUT_MS = Math.max(60_000, Number(process.env.IQSON_TASK_TIMEOUT_MS) || 20 * 60_000);
const MAX_OUTPUT = 60_000;

/** The key: IQSON_API_KEY, else the one the IQ Son terminal tool saved in ~/.iqson/config.json. */
function apiKey() {
  const fromEnv = process.env.IQSON_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".iqson", "config.json"), "utf8")).apiKey;
    if (typeof saved === "string" && saved.trim()) return saved.trim();
  } catch {
    // no saved key
  }
  return "";
}

class ToolError extends Error {}

async function api(pathname, { method = "GET", body, timeoutMs = 60_000 } = {}) {
  const key = apiKey();
  if (!key) {
    throw new ToolError(
      "No IQ Son key. Create one at https://iqson.ai/developer (Create coding key) and set it as IQSON_API_KEY in this MCP server's settings.",
    );
  }
  let res;
  try {
    res = await fetch(BASE + pathname, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        "X-IQSon-Client": "coder-tools",
        "X-IQSon-Client-Info": `mcp/${VERSION}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new ToolError(err?.name === "TimeoutError" ? "IQ Son did not answer in time. Try again." : `Could not reach IQ Son: ${err?.message ?? err}`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const message = json?.error?.message || json?.message || text.slice(0, 300) || res.statusText;
    if (res.status === 401) throw new ToolError(`IQ Son did not accept the key: ${message}`);
    if (res.status === 402) throw new ToolError(`The IQ Son wallet is empty: ${message} Top it up at https://iqson.ai/wallet.`);
    throw new ToolError(`IQ Son answered ${res.status}: ${message}`);
  }
  if (!json) throw new ToolError("IQ Son sent an answer that is not JSON.");
  return json;
}

async function models() {
  const list = (await api("/models")).data;
  return Array.isArray(list) ? list : [];
}

const price = (m) => (m.pricing ? `${m.pricing.input} in / ${m.pricing.output} out ${m.pricing.currency} per 1M tokens` : "price not listed");

const text = (t) => ({ content: [{ type: "text", text: t }] });

const TOOLS = [
  {
    name: "iqson_ask",
    title: "Ask an IQ Son model",
    description:
      "Send a question or a piece of work to an IQ Son model and get its answer as text. Good for a second opinion, a review of code or a plan, a translation, or a summary. The model sees only what you put in `prompt` (and `system`): include the code or text it needs. Paid from the user's IQ Son wallet.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The question or task, with everything the model needs to answer it." },
        model: { type: "string", description: "Model id from iqson_models. Left out: the first model in that list." },
        system: { type: "string", description: "Optional instructions on how to answer (role, tone, format)." },
        max_tokens: { type: "integer", minimum: 1, description: "Optional cap on the length of the answer." },
      },
      required: ["prompt"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run(args) {
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt) throw new ToolError("`prompt` is required.");
      let model = typeof args.model === "string" ? args.model.trim() : "";
      if (!model) {
        model = (await models())[0]?.id ?? "";
        if (!model) throw new ToolError("This key has no models. Open https://iqson.ai/developer to check it.");
      }
      const messages = [];
      if (typeof args.system === "string" && args.system.trim()) messages.push({ role: "system", content: args.system.trim() });
      messages.push({ role: "user", content: prompt });
      const body = { model, messages, stream: false };
      if (Number.isInteger(args.max_tokens) && args.max_tokens > 0) body.max_tokens = args.max_tokens;
      const out = await api("/chat/completions", { method: "POST", body, timeoutMs: ASK_TIMEOUT_MS });
      const answer = out?.choices?.[0]?.message?.content;
      if (typeof answer !== "string" || !answer.trim()) throw new ToolError("The model gave an empty answer.");
      const u = out.usage;
      const foot = u ? `\n\n[${out.model ?? model}: ${u.prompt_tokens ?? 0} tokens in, ${u.completion_tokens ?? 0} out]` : `\n\n[${out.model ?? model}]`;
      return text(answer + foot);
    },
  },
  {
    name: "iqson_models",
    title: "List IQ Son models",
    description: "List the IQ Son models this key can use, with each model's id, name, price and whether it can call tools.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run() {
      const list = await models();
      if (!list.length) return text("This key has no models.");
      return text(list.map((m) => `${m.id}: ${m.name ?? m.id} (${price(m)}${m.tools ? ", tools" : ""})`).join("\n"));
    },
  },
  {
    name: "iqson_wallet",
    title: "IQ Son wallet balance",
    description: "Show the balance of the IQ Son wallet this key pays from, the free coding allowance if the account has one, and where to top up.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run() {
      const w = await api("/wallet");
      const lines = [`Balance: ${w.balance} ${w.currency ?? w.asset ?? ""}`.trim()];
      const a = w.allowance;
      if (a && typeof a === "object") {
        const part = (label, x) => (x && typeof x.limit === "number" ? `${label} ${Math.max(0, x.limit - (x.used ?? 0))} of ${x.limit}` : "");
        const parts = [part("these 5 hours", a.session), part("this week", a.week), part("this month", a.month)].filter(Boolean);
        if (parts.length) lines.push(`Free coding allowance left (toman): ${parts.join(", ")}`);
      }
      if (w.depositUrl) lines.push(`Top up: ${w.depositUrl}`);
      return text(lines.join("\n"));
    },
  },
  {
    name: "iqson_image",
    title: "Make an image with IQ Son",
    description:
      "Make one picture from a text description with IQ Son's image model and return it. Counts toward the account's daily image limit. Needs a coding key.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "What the picture should show." },
        aspect_ratio: { type: "string", enum: ["1:1", "16:9", "9:16", "4:3", "3:4"], description: "Shape of the picture. Default 1:1." },
        save_to: { type: "string", description: "Optional absolute file path to also save the picture to (the right extension is added if missing)." },
      },
      required: ["prompt"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async run(args) {
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt) throw new ToolError("`prompt` is required.");
      const body = { prompt };
      if (typeof args.aspect_ratio === "string") body.aspect_ratio = args.aspect_ratio;
      const out = await api("/images/generations", { method: "POST", body, timeoutMs: ASK_TIMEOUT_MS });
      const img = out?.data?.[0];
      if (!img?.b64_json) throw new ToolError("IQ Son sent no picture.");
      const mimeType = img.media_type || "image/png";
      const content = [{ type: "image", data: img.b64_json, mimeType }];
      if (typeof args.save_to === "string" && args.save_to.trim()) {
        if (!path.isAbsolute(args.save_to.trim())) throw new ToolError("`save_to` must be an absolute path.");
        const ext = "." + (mimeType.split("/")[1] || "png").replace("jpeg", "jpg");
        let file = args.save_to.trim();
        if (!path.extname(file)) file += ext;
        if (fs.existsSync(file)) throw new ToolError(`${file} already exists. Pick another name.`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(img.b64_json, "base64"));
        content.push({ type: "text", text: `Saved to ${file}` });
      }
      return { content };
    },
  },
  {
    name: "iqson_code_task",
    title: "Hand a coding task to IQ Son Coder",
    description:
      "Give a coding task to the IQ Son Coder agent and wait for it to finish. The agent works on its own inside `cwd`: it reads the project, EDITS FILES and RUNS COMMANDS there without asking again, then reports what it did. Use it to hand off a self-contained piece of work (a fix, a feature, tests, a refactor). With `plan_only` it only reads and answers with a plan, changing nothing. Can take several minutes. Paid from the user's IQ Son wallet.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "The task in plain language, with the goal and what done looks like." },
        cwd: { type: "string", description: "Absolute path of the project folder the agent works in." },
        plan_only: { type: "boolean", description: "true: read-only, the agent changes nothing and answers with a plan. Default false." },
      },
      required: ["task", "cwd"],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async run(args) {
      const task = typeof args.task === "string" ? args.task.trim() : "";
      const cwd = typeof args.cwd === "string" ? args.cwd.trim() : "";
      if (!task) throw new ToolError("`task` is required.");
      if (!cwd || !path.isAbsolute(cwd)) throw new ToolError("`cwd` must be the absolute path of the project folder.");
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new ToolError(`${cwd} is not a folder.`);
      const key = apiKey();
      if (!key) throw new ToolError("No IQ Son key. Create one at https://iqson.ai/developer and set it as IQSON_API_KEY.");
      const cli = coderCli();
      const cliArgs = [cli, "--print", "--cwd", cwd];
      if (args.plan_only === true) cliArgs.push("--plan");
      const { code, out, timedOut } = await runCli(cliArgs, task, { ...process.env, IQSON_API_KEY: key, NO_COLOR: "1", FORCE_COLOR: "0" });
      const body = clip(stripAnsi(out).trim()) || "(the agent printed nothing)";
      if (timedOut) return { content: [{ type: "text", text: `The task was stopped after ${Math.round(TASK_TIMEOUT_MS / 60_000)} minutes. Files may be half changed; check the folder.\n\n${body}` }], isError: true };
      if (code !== 0) return { content: [{ type: "text", text: `IQ Son Coder ended with an error (exit ${code}).\n\n${body}` }], isError: true };
      return text(body);
    },
  },
];

/** Path of the IQ Son terminal tool's entry file: IQSON_CLI, else the `iqson-coder` package installed with this one. */
function coderCli() {
  const custom = process.env.IQSON_CLI?.trim();
  if (custom) {
    if (!fs.existsSync(custom)) throw new ToolError(`IQSON_CLI points to ${custom}, which does not exist.`);
    return custom;
  }
  try {
    const pkgFile = createRequire(import.meta.url).resolve("iqson-coder/package.json");
    const bin = JSON.parse(fs.readFileSync(pkgFile, "utf8")).bin;
    const rel = typeof bin === "string" ? bin : bin?.iqson;
    if (rel) return path.join(path.dirname(pkgFile), rel);
  } catch {
    // not installed
  }
  throw new ToolError("IQ Son Coder is not installed. Run `npm install -g iqson-coder` and set IQSON_CLI to its dist/cli.js, or reinstall iqson-mcp.");
}

function runCli(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let out = "";
    let timedOut = false;
    const add = (d) => {
      out += d;
      if (out.length > MAX_OUTPUT * 4) out = out.slice(-MAX_OUTPUT * 2);
    };
    child.stdout.setEncoding("utf8").on("data", add);
    child.stderr.setEncoding("utf8").on("data", add);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TASK_TIMEOUT_MS);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 1, out: `${out}\nCould not start IQ Son Coder: ${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, out, timedOut });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n");
const clip = (s) => (s.length > MAX_OUTPUT ? `[earlier output left out]\n${s.slice(-MAX_OUTPUT)}` : s);

// ---- protocol ----

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  const reply = (result) => isRequest && send({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => isRequest && send({ jsonrpc: "2.0", id, error: { code, message } });

  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "iqson", title: "IQ Son", version: VERSION },
        instructions:
          "IQ Son tools. iqson_ask sends a prompt to an IQ Son model (it sees only what you pass). iqson_code_task lets the IQ Son Coder agent edit files and run commands in a folder; say so to the user before using it. Everything is paid from the user's IQ Son wallet (iqson_wallet shows the balance).",
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS.map(({ run, ...tool }) => tool) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${params?.name}`);
      try {
        return reply(await tool.run(params.arguments && typeof params.arguments === "object" ? params.arguments : {}));
      } catch (err) {
        const message = err instanceof ToolError ? err.message : `Unexpected error: ${err?.message ?? err}`;
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    case "resources/list":
      return reply({ resources: [] });
    case "prompts/list":
      return reply({ prompts: [] });
    default:
      if (isRequest) return fail(-32601, `Method not found: ${method}`);
  }
}

if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log(VERSION);
  process.exit(0);
}
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`iqson-mcp ${VERSION}: MCP server for IQ Son (stdio).

Add it to an MCP client as the command  npx -y iqson-mcp  with the environment variable IQSON_API_KEY
set to a key from https://iqson.ai/developer. Tools: ${TOOLS.map((t) => t.name).join(", ")}.`);
  process.exit(0);
}

let pending = 0;
let closed = false;
// Not process.exit(): on Windows that can abort while a finished request is still closing its socket.
const done = () => {
  if (closed && pending === 0) setTimeout(() => process.exit(0), 5000).unref();
};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.method !== "string") return;
  pending++;
  handle(msg)
    .catch((err) => msg.id != null && send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(err?.message ?? err) } }))
    .finally(() => {
      pending--;
      done();
    });
});
rl.on("close", () => {
  closed = true;
  done();
});
process.stdout.on("error", () => process.exit(0));
