import React from "react";
import { api, mediaUrl } from "../lib/api";
import { L2_COMMUNES } from "../lib/communes";
import { acknowledgingEmpty } from "./AdminAction";

export type EditableEstablishment = {
  id: string;
  name: string;
  rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
  monthlyRentCents?: number;
  monthlyChargesCents?: number;
  address: string | null;
  city: string;
  description: string;
  descriptionEn?: string;
  cancellationPolicyEn?: string;
  coverMediaId: string | null;
  isVisible: boolean;
  maxGuests: number | null;
  publicationStatus?: string;
  tourismRegistrationNumber?: string | null;
  petsAllowed?: boolean | null;
  smokingAllowed?: boolean | null;
  partiesAllowed?: boolean | null;
  pmrAccessible?: boolean;
  cancellationPolicy?: string;
  depositCents?: number | null;
  depositReturnDays?: number | null;
};

type RentalKind = EditableEstablishment["rentalKind"];

function centsToInput(cents: number) {
  return (cents / 100).toFixed(2).replace(".", ",");
}

function parseEuroToCents(raw: string): number | null {
  const n = Number(String(raw).trim().replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null;
  return Math.round(n * 100);
}

function messageOf(e: unknown) {
  const code = e && typeof e === "object" && "error" in e ? String((e as { error: unknown }).error) : "Erreur";
  if (code === "COVER_NOT_FOUND") return "Choisissez une photo publiée de cet établissement.";
  if (code === "HAS_TENANTS") return "Retirez les locataires avant de passer cet établissement en meublé de tourisme.";
  if (code === "VALIDATION_ERROR") return "Certaines informations saisies ne sont pas valides.";
  if (code === "LISTING_FIELDS_EMPTY" && typeof (e as { message?: unknown }).message === "string") return `${(e as { message: string }).message} Rien n’a été enregistré.`;
  if (code === "CITY_OUT_OF_SCOPE") {
    return e && typeof e === "object" && "message" in e && typeof (e as { message?: unknown }).message === "string"
      ? String((e as { message: string }).message)
      : "Ce logement est hors du périmètre autorisé. Choisissez une commune de la liste.";
  }
  return "Certaines informations n’ont pas pu être enregistrées.";
}

function RuleSelect({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean | null) => void }) {
  return (
    <label className="text-sm font-semibold text-slate-700">
      {label}
      <select className="sdg-input mt-1" value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? null : e.target.value === "true")}>
        <option value="">Non renseigné</option>
        <option value="true">Oui</option>
        <option value="false">Non</option>
      </select>
    </label>
  );
}

export function EditEstablishmentModal({
  establishment,
  onClose,
  onSaved
}: {
  establishment: EditableEstablishment;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = React.useState(establishment.name);
  const [kind, setKind] = React.useState<RentalKind>(establishment.rentalKind);
  const [address, setAddress] = React.useState(establishment.address ?? "");
  const [city, setCity] = React.useState(establishment.city ?? "");
  const [description, setDescription] = React.useState(establishment.description ?? "");
  const [descriptionEn, setDescriptionEn] = React.useState(establishment.descriptionEn ?? "");
  const [cancellationPolicyEn, setCancellationPolicyEn] = React.useState(establishment.cancellationPolicyEn ?? "");
  const [coverMediaId, setCoverMediaId] = React.useState<string | null>(establishment.coverMediaId);
  const [maxGuests, setMaxGuests] = React.useState(establishment.maxGuests ? String(establishment.maxGuests) : "");
  const [registration, setRegistration] = React.useState(establishment.tourismRegistrationNumber ?? "");
  const [petsAllowed, setPetsAllowed] = React.useState<boolean | null>(establishment.petsAllowed ?? null);
  const [smokingAllowed, setSmokingAllowed] = React.useState<boolean | null>(establishment.smokingAllowed ?? null);
  const [partiesAllowed, setPartiesAllowed] = React.useState<boolean | null>(establishment.partiesAllowed ?? null);
  const [pmrAccessible, setPmrAccessible] = React.useState(Boolean(establishment.pmrAccessible));
  const [cancellationPolicy, setCancellationPolicy] = React.useState(establishment.cancellationPolicy ?? "");
  const [depositInput, setDepositInput] = React.useState(
    establishment.depositCents != null ? centsToInput(establishment.depositCents) : ""
  );
  const [depositReturnDays, setDepositReturnDays] = React.useState(
    establishment.depositReturnDays != null ? String(establishment.depositReturnDays) : ""
  );
  const [images, setImages] = React.useState<Array<{ id: string; title: string | null; thumbUrl: string }>>([]);
  const [rentInput, setRentInput] = React.useState(centsToInput(establishment.monthlyRentCents ?? 0));
  const [chargesInput, setChargesInput] = React.useState(centsToInput(establishment.monthlyChargesCents ?? 0));
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setName(establishment.name);
    setKind(establishment.rentalKind);
    setAddress(establishment.address ?? "");
    setCity(establishment.city ?? "");
    setDescription(establishment.description ?? "");
    setDescriptionEn(establishment.descriptionEn ?? "");
    setCancellationPolicyEn(establishment.cancellationPolicyEn ?? "");
    setCoverMediaId(establishment.coverMediaId);
    setMaxGuests(establishment.maxGuests ? String(establishment.maxGuests) : "");
    setRegistration(establishment.tourismRegistrationNumber ?? "");
    setPetsAllowed(establishment.petsAllowed ?? null);
    setSmokingAllowed(establishment.smokingAllowed ?? null);
    setPartiesAllowed(establishment.partiesAllowed ?? null);
    setPmrAccessible(Boolean(establishment.pmrAccessible));
    setCancellationPolicy(establishment.cancellationPolicy ?? "");
    setDepositInput(establishment.depositCents != null ? centsToInput(establishment.depositCents) : "");
    setDepositReturnDays(establishment.depositReturnDays != null ? String(establishment.depositReturnDays) : "");
    setRentInput(centsToInput(establishment.monthlyRentCents ?? 0));
    setChargesInput(centsToInput(establishment.monthlyChargesCents ?? 0));
    setError(null);
  }, [establishment]);

  React.useEffect(() => {
    void api.adminEstablishmentImages(establishment.id).then(setImages).catch(() => setImages([]));
  }, [establishment.id]);

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Indiquez le nom de l’établissement.");
      return;
    }
    const rentCents = parseEuroToCents(rentInput);
    const chargesCents = parseEuroToCents(chargesInput);
    const guests = maxGuests.trim() ? Number(maxGuests) : null;
    if (guests !== null && (!Number.isInteger(guests) || guests < 1 || guests > 30)) {
      setError("La capacité d’accueil doit être un nombre entre 1 et 30.");
      return;
    }
    if (kind === "UNFURNISHED_MONTHLY" && (rentCents == null || chargesCents == null)) {
      setError("Le loyer et les charges doivent être des montants valides.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await acknowledgingEmpty((acceptEmpty) => api.adminUpdateEstablishment(establishment.id, {
        ...(acceptEmpty ? { acceptEmpty } : {}),
        name: trimmed,
        address,
        city,
        description,
        descriptionEn,
        cancellationPolicyEn,
        coverMediaId,
        rentalKind: kind,
        maxGuests: guests,
        tourismRegistrationNumber: registration.trim() || null,
        petsAllowed,
        smokingAllowed,
        partiesAllowed,
        pmrAccessible,
        cancellationPolicy,
        depositCents: depositInput.trim() ? parseEuroToCents(depositInput) : null,
        depositReturnDays: depositReturnDays.trim() ? Number(depositReturnDays) : null,
        ...(kind === "UNFURNISHED_MONTHLY" ? { monthlyRentCents: rentCents ?? 0, monthlyChargesCents: chargesCents ?? 0 } : {})
      }));
      onSaved();
      onClose();
    } catch (e: unknown) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-900/40 p-3 sm:items-center" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-establishment-title"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="edit-establishment-title" className="text-lg font-bold text-slate-900">
            Modifier l’établissement
          </h2>
          <button type="button" className="sdg-btn-soft" onClick={onClose}>
            Fermer
          </button>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3">
          <label className="text-sm font-semibold text-slate-700">
            Nom
            <input className="sdg-input mt-1" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Type
            <select className="sdg-input mt-1" value={kind} onChange={(e) => setKind(e.target.value as RentalKind)}>
              <option value="FURNISHED_TOURISM">Meublé de tourisme</option>
              <option value="UNFURNISHED_MONTHLY">Logement loué vide au mois</option>
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Capacité d’accueil
            <input
              className="sdg-input mt-1"
              inputMode="numeric"
              placeholder="Nombre de voyageurs"
              value={maxGuests}
              onChange={(e) => setMaxGuests(e.target.value)}
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Ville
            <select className="sdg-input mt-1" value={city} onChange={(e) => setCity(e.target.value)}>
              <option value="">Choisissez une commune</option>
              {city && !L2_COMMUNES.includes(city as (typeof L2_COMMUNES)[number]) ? (
                <option value={city}>{city} (hors liste)</option>
              ) : null}
              {L2_COMMUNES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Adresse
            <input className="sdg-input mt-1" value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Descriptif
            <textarea className="sdg-input mt-1 min-h-28" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} />
            <span className="mt-1 block text-xs font-normal text-slate-500">L’accueil en montre un résumé pour les visiteurs non connectés. Les photos doivent être les vôtres, récentes et sans filigrane d’une autre plateforme.</span>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Description en anglais
            <textarea className="sdg-input mt-1 min-h-20" value={descriptionEn} maxLength={4000} onChange={(e) => setDescriptionEn(e.target.value)} />
            <span className="mt-1 block text-xs font-normal text-slate-500">Si ce champ est vide, la fiche anglaise indiquera « Description en français ».</span>
          </label>
          <p className="text-xs text-slate-500">
            La publication publique est validée par l’administrateur. Statut : {establishment.publicationStatus ?? "DRAFT"}.
          </p>
          <label className="text-sm font-semibold text-slate-700">
            Numéro d’enregistrement (facultatif)
            <input className="sdg-input mt-1" value={registration} maxLength={80} onChange={(e) => setRegistration(e.target.value)} />
          </label>
          <RuleSelect label="Animaux acceptés" value={petsAllowed} onChange={setPetsAllowed} />
          <RuleSelect label="Fumeur autorisé" value={smokingAllowed} onChange={setSmokingAllowed} />
          <RuleSelect label="Fêtes autorisées" value={partiesAllowed} onChange={setPartiesAllowed} />
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={pmrAccessible} onChange={(e) => setPmrAccessible(e.target.checked)} /> Accessible PMR
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Conditions d’annulation
            <textarea className="sdg-input mt-1 min-h-20" value={cancellationPolicy} maxLength={4000} onChange={(e) => setCancellationPolicy(e.target.value)} />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Conditions d’annulation en anglais
            <textarea className="sdg-input mt-1 min-h-20" value={cancellationPolicyEn} maxLength={4000} onChange={(e) => setCancellationPolicyEn(e.target.value)} />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Caution (€)
            <input className="sdg-input mt-1" inputMode="decimal" value={depositInput} onChange={(e) => setDepositInput(e.target.value)} />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Délai de restitution de la caution (jours)
            <input className="sdg-input mt-1" inputMode="numeric" value={depositReturnDays} onChange={(e) => setDepositReturnDays(e.target.value)} />
          </label>
          <div>
            <p className="text-sm font-semibold text-slate-700">Image d’accroche</p>
            <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                className={`shrink-0 rounded-xl border px-3 py-2 text-xs font-semibold ${coverMediaId ? "border-slate-200 text-slate-600" : "border-water-600 bg-water-50 text-water-900"}`}
                onClick={() => setCoverMediaId(null)}
              >
                Aucune
              </button>
              {images.map((image) => (
                <button
                  key={image.id}
                  type="button"
                  className={`h-16 w-24 shrink-0 overflow-hidden rounded-xl border-2 ${coverMediaId === image.id ? "border-water-600" : "border-transparent"}`}
                  onClick={() => setCoverMediaId(image.id)}
                >
                  <img src={mediaUrl(image.thumbUrl)} alt={image.title?.trim() || "Photo du logement"} className="h-full w-full object-cover" />
                </button>
              ))}
            </div>
            {images.length === 0 ? <p className="mt-1 text-xs text-slate-500">Publiez une photo dans les médias de ce logement pour l’utiliser ici.</p> : null}
          </div>
          {kind === "UNFURNISHED_MONTHLY" ? (
            <>
              <label className="text-sm font-semibold text-slate-700">
                Loyer hors charges (€)
                <input className="sdg-input mt-1" inputMode="decimal" value={rentInput} onChange={(e) => setRentInput(e.target.value)} />
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Provisions pour charges (€)
                <input className="sdg-input mt-1" inputMode="decimal" value={chargesInput} onChange={(e) => setChargesInput(e.target.value)} />
              </label>
            </>
          ) : null}
        </div>
        {error ? <p className="mt-3 text-sm font-semibold text-rose-700">{error}</p> : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="sdg-btn-primary" disabled={busy} onClick={() => void save()}>
            Enregistrer
          </button>
          <button type="button" className="sdg-btn-soft" disabled={busy} onClick={onClose}>
            Annuler
          </button>
        </div>
      </div>
    </div>
  );
}
