import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable, pipeline, type Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createBrotliDecompress, createUnzip, createZstdDecompress } from "node:zlib";
import { SocksProxyAgent } from "socks-proxy-agent";

type Transport = (request: Request) => Promise<Response>;

function parseProxy(raw: string): URL {
  try {
    return new URL(raw.replace(/^socks:\/\//i, "socks5://"));
  } catch {
    throw new TypeError("Invalid provider proxy URL");
  }
}

export function createProxyTransport(raw: string): Transport {
  const proxy = parseProxy(raw);
  switch (proxy.protocol) {
    case "http:":
    case "https:":
      return (request) => Bun.fetch(request, {
        proxy: { url: proxy.href, respectNoProxy: false },
        redirect: "manual",
        signal: request.signal,
        timeout: false,
      });
    case "socks4:":
    case "socks4a:":
    case "socks5:":
    case "socks5h:": {
      let agent: SocksProxyAgent;
      try {
        agent = new SocksProxyAgent(proxy);
      } catch {
        throw new TypeError("Invalid SOCKS proxy configuration");
      }
      return (request) => sendViaSocks(request, agent);
    }
    default:
      throw new TypeError("Unsupported provider proxy protocol");
  }
}

function decodeResponse(incoming: IncomingMessage, headers: Headers): Readable {
  const encoding = headers.get("content-encoding");
  if (!encoding) return incoming;

  const decoders: Transform[] = [];
  for (const name of encoding.toLowerCase().split(",").map((value) => value.trim()).reverse()) {
    switch (name) {
      case "gzip":
      case "deflate":
        decoders.push(createUnzip());
        break;
      case "br":
        decoders.push(createBrotliDecompress());
        break;
      case "zstd":
        decoders.push(createZstdDecompress());
        break;
      case "identity":
        break;
      default:
        decoders.forEach((decoder) => decoder.destroy());
        return incoming;
    }
  }
  if (!decoders.length) return incoming;

  headers.delete("content-encoding");
  headers.delete("content-length");
  pipeline([incoming, ...decoders], () => {
    // The last stream forwards errors to the Response body.
  });
  return decoders[decoders.length - 1];
}

function toResponse(incoming: IncomingMessage, request: Request): Response {
  const headers = new Headers();
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    headers.append(incoming.rawHeaders[index], incoming.rawHeaders[index + 1]);
  }

  const status = incoming.statusCode!;
  const init = { status, statusText: incoming.statusMessage, headers };
  if (request.method === "HEAD" || status === 204 || status === 205 || status === 304) {
    incoming.resume();
    return new Response(null, init);
  }

  const stream = decodeResponse(incoming, headers);
  const source = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
  const body = new TransformStream<Uint8Array, Uint8Array>();
  void source.pipeTo(body.writable, { signal: request.signal }).catch(() => {
    // The pipe propagates failures and cancellation to the response stream.
  });
  return new Response(body.readable, init);
}

function sendViaSocks(request: Request, agent: SocksProxyAgent): Promise<Response> {
  const url = new URL(request.url);
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const outgoing = send(url, {
      agent,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      signal: request.signal,
    }, (incoming) => {
      try {
        resolve(toResponse(incoming, request));
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    outgoing.once("error", reject);

    if (request.body) {
      const body = Readable.fromWeb(request.body as unknown as NodeReadableStream<Uint8Array>);
      pipeline(body, outgoing, (error) => {
        if (error) reject(error);
      });
    } else {
      outgoing.end();
    }
  });
}
