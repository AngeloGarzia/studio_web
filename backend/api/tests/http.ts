import request from "supertest";
import type { Express } from "express";
import type { Agent } from "supertest";
import { createTestApp } from "./app.js";
import type { TestUser } from "./factories.js";
import { settleDispatches } from "../src/modules/mail/mailOutbox.js";

export const TEST_APP_ORIGIN = "http://localhost:5173";

let app: Express | undefined;

export function getTestApp(): Express {
  if (!app) app = createTestApp();
  return app;
}

function withAppOrigin<T extends ReturnType<typeof request> | Agent>(client: T): T {
  for (const method of ["post", "put", "patch", "delete"] as const) {
    const original = client[method].bind(client);
    (client as unknown as Record<string, (url: string) => ReturnType<typeof original>>)[method] = (url: string) => {
        const req = original(url).set("Origin", TEST_APP_ORIGIN);
        // Les e-mails passent par la file avant l’envoi : on les laisse partir avant de rendre la main au test.
        const end = req.end.bind(req) as (cb: (...a: unknown[]) => void) => unknown;
        (req as unknown as { end: unknown }).end = (cb: (...a: unknown[]) => void) =>
          end((...a) => void settleDispatches(/\/auth\/(register|forgot-password)/.test(url) ? 5000 : 1000).then(() => cb(...a)));
        return req;
      };
  }
  return client;
}

/** Requêtes sans Origin : réservé aux tests qui vérifient le refus. */
export function rawHttpClient() {
  return request(getTestApp());
}

export function httpClient() {
  return withAppOrigin(request(getTestApp()));
}

export function cookieClient() {
  return withAppOrigin(request.agent(getTestApp()));
}

/** Agent SuperTest dont le cookie `sdg_token` est posé après login. */
export async function loginCookieClient(user: TestUser) {
  const agent = cookieClient();
  const res = await agent.post("/api/auth/login").send({ email: user.email, password: user.password });
  if (res.status !== 200) {
    throw new Error(`Login test échoué (${res.status}): ${JSON.stringify(res.body)}`);
  }
  return agent;
}
