import request from "supertest";
import type { Express } from "express";
import { createTestApp } from "./app.js";
import type { TestUser } from "./factories.js";

let app: Express | undefined;

export function getTestApp(): Express {
  if (!app) app = createTestApp();
  return app;
}

export function httpClient() {
  return request(getTestApp());
}

export function cookieClient() {
  return request.agent(getTestApp());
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
