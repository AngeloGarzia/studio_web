import React from "react";
import { useNavigate } from "react-router-dom";
import { api, readApiError } from "../lib/api";
import { useAuth } from "../lib/auth";

export function RegisterPage() {
  const nav = useNavigate();
  const { refresh } = useAuth();
  const [profileName, setProfileName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pendingMail, setPendingMail] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const result = await api.register({
        email,
        password,
        profileName: profileName || undefined,
        phone: phone || undefined
      });
      setPassword("");
      if (result && typeof result === "object" && "ok" in result && (result as { ok?: unknown }).ok === true) {
        setPendingMail(true);
        return;
      }
      await refresh();
      nav("/");
    } catch (err: unknown) {
      setPassword("");
      const parsed = readApiError(err);
      const code = parsed.code;
      if (code === "RATE_LIMITED") {
        setError("Trop de tentatives. Attends quelques minutes puis réessaie.");
      } else if (code === "VALIDATION_ERROR" && parsed.issues.length) {
        const msg = String(parsed.issues[0]?.message ?? "");
        if (msg.includes("PASSWORD_TOO_SHORT") || msg.includes("Too small")) {
          setError("Mot de passe : 10 caractères minimum.");
        } else if (msg.includes("PASSWORD_NEED")) {
          setError("Mot de passe : au moins une lettre et un chiffre.");
        } else {
          setError("Données invalides. Vérifie le formulaire.");
        }
      } else {
        setError(code || "Erreur");
      }
    }
  };

  return (
    <div className="sdg-container py-12">
      <h1 className="sdg-title">Inscription</h1>
      <p className="sdg-subtitle mt-2">
        Crée un compte pour suivre tes messages et tes réservations. Après une demande sans compte, un lien à usage
        unique est envoyé à l’adresse e-mail indiquée.
      </p>

      <div className="sdg-card mx-auto mt-6 max-w-md p-5">
        {pendingMail ? (
          <p className="text-sm font-semibold text-slate-700">
            Si un compte invité existe pour cette adresse, un lien vient d’être envoyé. Ouvre-le pour choisir ton mot de
            passe. Aucun accès n’est ouvert avant ce clic.
          </p>
        ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <div>
            <label className="sdg-label">Nom (optionnel)</label>
            <input className="sdg-input" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
          </div>

          <div>
            <label className="sdg-label">Téléphone (optionnel)</label>
            <input className="sdg-input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>

          <div>
            <label className="sdg-label">Email</label>
            <input className="sdg-input" value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
          </div>

          <div>
            <label className="sdg-label">Mot de passe</label>
            <input
              className="sdg-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              required
              minLength={10}
              autoComplete="new-password"
            />
            <p className="mt-1 text-xs font-semibold text-slate-500">Au moins 10 caractères, une lettre et un chiffre.</p>
          </div>

          {error && <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</div>}

          <button className="sdg-btn-primary w-full" type="submit">
            Créer mon compte
          </button>
        </form>
        )}
      </div>
    </div>
  );
}

