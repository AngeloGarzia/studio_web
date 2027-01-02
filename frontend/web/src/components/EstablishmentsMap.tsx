import React from "react";
import L from "leaflet";
import { useLocale } from "../lib/locale";
import "leaflet/dist/leaflet.css";

export type MapEstablishment = {
  id: string;
  name: string;
  city?: string;
  distanceThermesKm?: number | null;
};

type Props = {
  establishments: MapEstablishment[];
  choosingId: string | null;
  actionLabel: string;
  onSelect: (id: string) => void;
};

/** Zone approximative seulement : aucun pin à l'adresse exacte d'un logement. */
const BALARUC: L.LatLngExpression = [43.441, 3.677];
const THERMES: L.LatLngExpression = [43.43664, 3.67584];

export function EstablishmentsMap({ establishments, choosingId, actionLabel, onSelect }: Props) {
  const { t } = useLocale();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const mapRef = React.useRef<L.Map | null>(null);

  React.useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      scrollWheelZoom: false,
      attributionControl: true
    }).setView(BALARUC, 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
    L.circle(BALARUC, { radius: 1500, color: "#0e7490", weight: 2, fillOpacity: 0.08 }).addTo(map);
    L.circleMarker(THERMES, { radius: 7, color: "#b45309", fillColor: "#f59e0b", fillOpacity: 0.9 })
      .bindTooltip("Thermes de Balaruc-les-Bains")
      .addTo(map);
    mapRef.current = map;
    const onResize = () => map.invalidateSize();
    window.addEventListener("resize", onResize);
    requestAnimationFrame(() => map.invalidateSize());
    return () => {
      window.removeEventListener("resize", onResize);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  if (establishments.length === 0) return null;

  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-water-200/70 shadow-sm">
      <div ref={containerRef} className="h-[280px] w-full md:h-[360px]" role="img" aria-label={t("map.aria")} />
      <ul className="divide-y divide-slate-100 bg-white">
        {establishments.map((lodging) => (
          <li key={lodging.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-sm text-slate-700">
              <strong className="text-slate-900">{lodging.name}</strong>
              {lodging.city ? ` · ${lodging.city}` : ""}
              {lodging.distanceThermesKm != null
                ? ` · ${t("lodging.distanceThermes", { km: lodging.distanceThermesKm })}`
                : ""}
            </span>
            <button
              type="button"
              className="sdg-btn-primary shrink-0"
              disabled={choosingId === lodging.id}
              onClick={() => onSelect(lodging.id)}
            >
              {choosingId === lodging.id ? t("map.open") : actionLabel}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
