import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createTLSServer } from "node:https";
import { connect, createServer as createTCPServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Effect } from "effect";
import plugin from "../dist/index.js";

const run = promisify(execFile);
const packagePath = fileURLToPath(new URL("../", import.meta.url));

async function listen(t, server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return server.address().port;
}

function forward(client, port, onConnect) {
  const server = connect(port, "127.0.0.1", () => {
    onConnect();
    client.pipe(server).pipe(client);
  });
  client.once("close", () => server.destroy());
  server.once("error", () => client.destroy());
  client.once("error", () => server.destroy());
}

async function httpProxy(t, port, targets) {
  const server = createServer();
  server.on("connect", (request, socket) => {
    targets.push({ host: request.url, auth: request.headers["proxy-authorization"] });
    forward(socket, port, () => socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
  });
  return listen(t, server);
}

async function socks5Proxy(t, port, targets) {
  return listen(t, createTCPServer((socket) => {
    socket.once("data", (greeting) => {
      assert.deepEqual([...greeting], [5, 1, 0]);
      socket.write(Buffer.from([5, 0]));
      socket.once("data", (command) => {
        assert.deepEqual([...command.subarray(0, 4)], [5, 1, 0, 3]);
        const end = 5 + command[4];
        targets.push(command.toString("utf8", 5, end) + ":" + command.readUInt16BE(end));
        forward(socket, port, () => socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])));
      });
    });
  }));
}

test("global fetch keeps unmatched requests direct, preserves auth and streams a matched request", async (t) => {
  const requests = [];
  let release;
  const tail = new Promise((resolve) => { release = resolve; });
  t.after(release);
  const upstream = await listen(t, createServer(async (req, res) => {
    const body = await Array.fromAsync(req);
    requests.push({ url: req.url, headers: req.headers, body: Buffer.concat(body).toString() });
    if (req.url === "/redirect") {
      res.writeHead(307, { location: "http://other.proxy.test/private" }).end();
    } else if (req.url === "/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" }).write("data: first\n\n");
      await tail;
      res.end("data: last\n\n");
    } else {
      res.end("direct");
    }
  }));
  const targets = [];
  const proxy = await httpProxy(t, upstream, targets);
  t.mock.method(console, "warn", () => {});
  const previous = process.env.OPENCODE_PROVIDER_PROXY;
  process.env.OPENCODE_PROVIDER_PROXY = JSON.stringify({
    "model.proxy.test": `http://test:p%40ss@127.0.0.1:${proxy}`,
    [`127.0.0.1:${upstream}`]: "invalid",
  });
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_PROVIDER_PROXY;
    else process.env.OPENCODE_PROVIDER_PROXY = previous;
  });

  const context = {
    session: { hook: () => Effect.void },
    provider: { transform: () => Effect.void },
  };
  const originalFetch = globalThis.fetch;
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    yield* plugin.effect(context);
    yield* Effect.promise(async () => {
      assert.equal(await (await fetch(`http://localhost:${upstream}/direct`)).text(), "direct");
      assert.equal(targets.length, 0);

      const request = new Request("http://model.proxy.test/stream", {
        method: "POST",
        headers: { authorization: "Bearer mock-key" },
        body: "payload",
      });
      const res = await fetch(request, { headers: { "x-test": "present" }, signal: AbortSignal.timeout(5000) });
      const reader = res.body.getReader();
      assert.equal(new TextDecoder().decode((await reader.read()).value), "data: first\n\n");
      release();
      assert.equal(new TextDecoder().decode((await reader.read()).value), "data: last\n\n");
      assert.equal((await reader.read()).done, true);
      assert.equal(requests[1].headers.authorization, "Bearer mock-key");
      assert.equal(requests[1].headers["x-test"], "present");
      assert.equal(requests[1].headers["proxy-authorization"], undefined);
      assert.equal(requests[1].body, "payload");
      assert.deepEqual(targets[0], { host: "model.proxy.test:80", auth: `Basic ${Buffer.from("test:p@ss").toString("base64")}` });
      await assert.rejects(fetch(`http://127.0.0.1:${upstream}/must-not-send`), /No usable proxy/);
      await assert.rejects(fetch("http://model.proxy.test/redirect"), /Proxy request/);
      assert.equal(requests.some((item) => ["/private", "/must-not-send"].includes(item.url)), false);
    });
  })));
  assert.equal(globalThis.fetch, originalFetch);
});

test("OpenCode sends native OpenAI requests through both HTTP CONNECT and SOCKS5h", {
  skip: !process.env.OPENCODE_BIN,
  timeout: 120_000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "opencode-provider-proxy-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const configDir = join(root, "config", "opencode");
  await mkdir(configDir, { recursive: true });

  const key = join(root, "key.pem");
  const cert = join(root, "cert.pem");
  await run(process.env.OPENSSL_BIN || "openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
    "-subj", "/CN=model.proxy.test", "-addext", "subjectAltName=DNS:model.proxy.test",
    "-keyout", key, "-out", cert,
  ]);
  const tls = { key: await readFile(key), cert: await readFile(cert) };
  const received = [];
  const upstream = await listen(t, createTLSServer(tls, async (req, res) => {
    const body = Buffer.concat(await Array.fromAsync(req));
    received.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    const message = {
      type: "message", id: "msg_proxy", role: "assistant", status: "completed",
      content: [{ type: "output_text", text: "proxied-response", annotations: [] }],
    };
    const events = [
      { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
      { type: "response.output_text.delta", item_id: message.id, output_index: 0, content_index: 0, delta: "proxied-response" },
      { type: "response.output_item.done", output_index: 0, item: message },
      { type: "response.completed", response: { id: "resp_proxy", status: "completed", output: [message] } },
    ];
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  }));
  const httpTargets = [];
  const socksTargets = [];
  const http = await httpProxy(t, upstream, httpTargets);
  const socks = await socks5Proxy(t, upstream, socksTargets);
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"),
    OPENCODE_TEST_HOME: root,
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_PROVIDER_PROXY_LOG_DIR: root,
    OPENCODE_PROVIDER_PROXY: "",
    OPENAI_API_KEY: "mock-opencode-key",
    NODE_EXTRA_CA_CERTS: cert,
  };
  for (const [url, transport] of [
    [`http://127.0.0.1:${http}`, "http"],
    [`socks5h://127.0.0.1:${socks}`, undefined],
  ]) {
    const count = received.length;
    await writeFile(join(configDir, "opencode.json"), JSON.stringify({
      plugins: [packagePath],
      update: "disable",
      providers: { openai: { settings: { baseURL: "https://model.proxy.test/v1", transport } } },
    }));
    await writeFile(join(configDir, "provider-proxy.json"), JSON.stringify({
      "api.openai.com": url,
      "model.proxy.test:443": url,
    }));
    const command = run(process.env.OPENCODE_BIN, [
      "--standalone", "--print-logs", "run", "--model", "openai/gpt-5.4-mini", "--title", "proxy-smoke",
      "--format", "json", "Say hello",
    ], { cwd: root, env, timeout: 45_000 });
    command.child.stdin.end();
    const { stdout, stderr } = await command.catch(async (error) => {
      const log = await readFile(join(root, "opencode-provider-proxy-debug.log"), "utf8").catch(() => "");
      assert.fail(`${url}: ${error.stdout}\n${error.stderr}\n${log}\nCONNECT: ${JSON.stringify(httpTargets)}; SOCKS: ${JSON.stringify(socksTargets)}`);
    });
    assert.match(stdout, /proxied-response/, `${stdout}\n${stderr}`);
    assert.doesNotMatch(stderr, /session websocket connect failed/);
    assert.ok(received.length > count);
    assert.equal(received[count].url, "/v1/responses");
    assert.equal(received[count].headers.authorization, "Bearer mock-opencode-key");
    assert.equal(received[count].body.stream, true);
  }
  assert.equal(httpTargets[0].host, "model.proxy.test:443");
  assert.equal(socksTargets[0], "model.proxy.test:443");
  const log = await readFile(join(root, "opencode-provider-proxy-debug.log"), "utf8");
  assert.match(log, /session POST model\.proxy\.test → 200/);
  assert.doesNotMatch(log, /mock-opencode-key|Say hello/);
});
