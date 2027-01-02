import { describe, expect, it } from "vitest";
import { createClient, createGuest, seedVisibleEstablishment } from "./factories.js";
import { httpClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

describe("e-mails de compte hors contexte logement", () => {
  it("envoie le lien de réinitialisation depuis /auth", async () => {
    await seedVisibleEstablishment();
    const client = await createClient("client-mail@test.local");

    const res = await httpClient().post("/api/auth/forgot-password").send({ email: client.email });

    expect(res.status).toBe(200);
    const outbox = getTestMailOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to[0]!.email).toBe(client.email);
    expect(outbox[0]!.text).toContain("/choisir-mot-de-passe?token=");
    expect(outbox[0]!.text).toContain("balaruc.fr");
  });

  it("envoie le lien d’activation d’un invité sans aucun logement", async () => {
    const guest = await createGuest("guest-mail@test.local");

    const res = await httpClient().post("/api/auth/forgot-password").send({ email: guest.email });

    expect(res.status).toBe(200);
    const outbox = getTestMailOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to[0]!.email).toBe(guest.email);
  });
});
