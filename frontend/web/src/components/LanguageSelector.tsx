import { api } from "../lib/api";
import { useLocale } from "../lib/locale";

export function LanguageSelector() {
  const { locale, setLocale, t } = useLocale();
  const choose = (next: "fr" | "en") => {
    setLocale(next);
    void api.savePreferredLocale(next).catch(() => {});
  };
  return (
    <div className="sdg-lang inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white/80 px-1 py-0.5" role="group" aria-label={t("lang.switch")}>
      <button
        type="button"
        className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${locale === "fr" ? "bg-water-700 text-white" : "text-slate-700"}`}
        aria-pressed={locale === "fr"}
        onClick={() => choose("fr")}
      >
        {t("lang.fr")}
      </button>
      <button
        type="button"
        className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${locale === "en" ? "bg-water-700 text-white" : "text-slate-700"}`}
        aria-pressed={locale === "en"}
        onClick={() => choose("en")}
      >
        {t("lang.en")}
      </button>
    </div>
  );
}
