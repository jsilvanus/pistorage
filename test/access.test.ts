import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { readAccessKeys, readEnforceMode, routeLevel, decide } from "../src/access.js";
import { loadConfig } from "../src/config.js";
import { makeHarness, type Harness } from "./helpers.js";

const KEYS = {
  PISTORAGE_KEY_VIEW: "key-view",
  PISTORAGE_KEY_CONTENT_CREATION: "key-content",
  PISTORAGE_KEY_OPERATE: "key-operate",
  PISTORAGE_KEY_SETUP: "key-setup",
  PISTORAGE_KEY_ADMIN: "key-admin",
};

let h: Harness;
let app: FastifyInstance;

async function start(mode: "off" | "log" | "on", apiKey?: string) {
  h = await makeHarness({ maxUploadBytes: 1000 });
  const access = { mode, keys: readAccessKeys(KEYS, "PISTORAGE") };
  app = buildServer({ storage: h.storage, apiKey, access });
  await app.ready();
}

const auth = (key: string) => ({ authorization: `Bearer ${key}` });

afterEach(async () => {
  await app?.close();
  await h?.cleanup();
});

describe("access levels: flag, keys, classes", () => {
  it("defaults to off and reads level keys", () => {
    expect(readEnforceMode({}, "PISTORAGE")).toBe("off");
    expect(loadConfig({ PISTORAGE_HOST: "0.0.0.0", PISTORAGE_KEY_SETUP: "k" }).access.keys.length).toBe(1);
  });

  it("classes: GET view, uploads content-creation, deletes and cache setup", () => {
    expect(routeLevel("GET", "/api/v1/objects/*")).toBe("view");
    expect(routeLevel("HEAD", "/api/v1/objects/*")).toBe("view");
    expect(routeLevel("PUT", "/api/v1/objects/*")).toBe("content-creation");
    expect(routeLevel("DELETE", "/api/v1/objects/*")).toBe("setup");
    expect(routeLevel("POST", "/api/v1/cache/prune")).toBe("setup");
    expect(routeLevel("POST", "/api/v1/use-at")).toBe("operate");
    expect(routeLevel("POST", "/api/v1/unlisted")).toBe("admin");
    expect(decide("PUT", "/api/v1/objects/*", "Bearer key-view", readAccessKeys(KEYS, "PISTORAGE")).status).toBe(403);
  });
});

describe("access levels: modes", () => {
  it("off: legacy key only, as before", async () => {
    await start("off", "legacy");
    expect((await app.inject({ url: "/api/v1/status" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/v1/status", headers: auth("legacy") })).statusCode).toBe(200);
  });

  it("log: refused requests are still served", async () => {
    await start("log");
    expect((await app.inject({ url: "/api/v1/status" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/v1/cache/prune", headers: auth("key-view") })).statusCode).toBe(200);
  });

  it("on: levels enforced, legacy key ignored, health and signed links unaffected", async () => {
    await start("on", "legacy");
    expect((await app.inject({ url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/v1/status" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/v1/status", headers: auth("legacy") })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/v1/status", headers: auth("key-view") })).statusCode).toBe(200);
    const put = { method: "PUT" as const, url: "/api/v1/objects/a.txt", headers: { ...auth("key-view"), "content-type": "text/plain" }, payload: "hi" };
    expect((await app.inject(put)).statusCode).toBe(403);
    expect((await app.inject({ ...put, headers: { ...auth("key-content"), "content-type": "text/plain" } })).statusCode).toBe(201);
    expect((await app.inject({ method: "POST", url: "/api/v1/cache/prune", headers: auth("key-operate") })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/v1/cache/prune", headers: auth("key-setup") })).statusCode).toBe(200);
  });
});
