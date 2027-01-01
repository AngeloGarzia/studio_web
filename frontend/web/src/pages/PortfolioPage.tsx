import React from "react";
import { api, mediaUrl } from "../lib/api";
import { useLocale } from "../lib/locale";

/** Vue publique uniquement — jamais de clés S3 / chemins stockage. */
type Media = {
  id: string;
  title?: string | null;
  type: string;
  url?: string | null;
  publicUrl?: string | null;
  thumbUrl?: string | null;
};

export function PortfolioPage() {
  const { t } = useLocale();
  const [items, setItems] = React.useState<Media[]>([]);

  React.useEffect(() => {
    void (async () => {
      try {
        const m = (await api.publicPortfolio()) as Media[];
        setItems(m);
      } catch {
        setItems([]);
      }
    })();
  }, []);

  return (
    <div className="sdg-container py-10">
      <h1 className="sdg-title">{t("portfolio.title")}</h1>
      <p className="sdg-subtitle mt-2">{t("portfolio.lead")}</p>

      <div className="sdg-card mt-6 p-4 md:p-5">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {items.map((it) => {
            const url = mediaUrl(it.url ?? it.publicUrl ?? "");
            return (
              <div key={it.id} className="rounded-2xl border border-white/50 bg-white/60 p-3 shadow-lg shadow-water-900/5">
                <div className="mb-2 text-sm font-extrabold tracking-tight text-slate-900">
                  {it.title ?? (it.type === "video" ? t("portfolio.video") : t("portfolio.photo"))}
                </div>
                <div className="overflow-hidden rounded-xl bg-slate-50">
                  {it.type === "video" ? (
                    url ? (
                      <video controls className="h-auto w-full">
                        <source src={url} />
                      </video>
                    ) : (
                      <div className="p-3 text-sm text-slate-600">{t("portfolio.videoMissing")}</div>
                    )
                  ) : url ? (
                    <img src={url} alt={it.title ?? "media"} className="h-auto w-full" />
                  ) : (
                    <div className="p-3 text-sm text-slate-600">{t("portfolio.imageMissing")}</div>
                  )}
                </div>
              </div>
            );
          })}
          {items.length === 0 && <div className="text-sm text-slate-600">{t("portfolio.empty")}</div>}
        </div>
      </div>
    </div>
  );
}
