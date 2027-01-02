import React from "react";
import { api } from "../lib/api";
import { useLocale } from "../lib/locale";

type Review = { rating: number; body: string; ownerReply: string | null };

export function PublicReviews({ slug, initial, total }: { slug: string; initial: Review[]; total: number }) {
  const { t } = useLocale();
  const [more, setMore] = React.useState<Review[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const reviews = [...initial, ...more];

  const load = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const next = await api.publicReviews(slug, reviews.length);
      if (next.length === 0) setDone(true);
      setMore((prev) => [...prev, ...next]);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {reviews.map((review, index) => (
        <p key={`${review.rating}-${index}`}>
          {t("lodging.review", { rating: review.rating, body: review.body })}
          {review.ownerReply ? t("lodging.ownerReply", { reply: review.ownerReply }) : ""}
        </p>
      ))}
      {failed ? <p role="alert">{t("lodging.reviewsError")}</p> : null}
      {!done && reviews.length < total ? (
        <button type="button" className="sdg-btn-soft mt-2" disabled={busy} onClick={() => void load()}>
          {t("lodging.moreReviews")}
        </button>
      ) : null}
    </>
  );
}
