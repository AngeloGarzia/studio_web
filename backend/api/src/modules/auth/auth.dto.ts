import { z } from "zod";
import { PasswordSchema } from "../../shared/password.js";

export const LoginBodySchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(128)
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

export const RegisterBodySchema = z.object({
  email: z.string().email().max(320),
  /** Ignoré : le mot de passe se choisit via le lien reçu par e-mail. */
  password: PasswordSchema.optional(),
  /** Ignorés : aucune coordonnée n’est retenue avant preuve de l’adresse. */
  profileName: z.string().max(120).optional(),
  phone: z.string().max(40).optional()
});
export type RegisterBody = z.infer<typeof RegisterBodySchema>;

export const SetupPasswordBodySchema = z.object({
  token: z.string().trim().min(32).max(128),
  password: PasswordSchema,
  /** Coordonnées confirmées par le titulaire d’un compte invité ; absentes, elles sont effacées. */
  profileName: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  residenceAddress: z.string().trim().max(300).optional()
});
export const SetupDetailsBodySchema = SetupPasswordBodySchema.pick({ token: true });
export type SetupPasswordBody = z.infer<typeof SetupPasswordBodySchema>;

export const ForgotPasswordBodySchema = z.object({
  email: z.string().email().max(320)
});
export type ForgotPasswordBody = z.infer<typeof ForgotPasswordBodySchema>;
