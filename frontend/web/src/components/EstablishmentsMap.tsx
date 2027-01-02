import React from "react";
import L from "leaflet";
import { useLocale } from "../lib/locale";
import { communeZone } from "../lib/communes";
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

  const hasData = establishments.length > 0;
  const zones = React.useMemo(() => {
    const byName = new Map<string, { name: string; center: [number, number]; count: number }>();
    for (const lodging of establishments) {
      const zone = communeZone(lodging.city);
      if (!zone) continue;
      const current = byName.get(zone.name);
      byName.set(zone.name, { ...zone, count: (current?.count ?? 0) + 1 });
    }
    return [...byName.values()];
  }, [establishments]);

  React.useEffect(() => {
    if (!hasData || !containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      scrollWheelZoom: false,
      zoomControl: false,
      attributionControl: true
    }).setView(BALARUC, 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);
    mapRef.current = map;
    const onResize = () => map.invalidateSize();
    window.addEventListener("resize", onResize);
    const frame = requestAnimationFrame(() => map.invalidateSize());
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      map.remove();
      mapRef.current = null;
    };
  }, [hasData]);

  React.useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const zoom = L.control.zoom({ zoomInTitle: t("map.zoomIn"), zoomOutTitle: t("map.zoomOut") }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    L.circleMarker(THERMES, { radius: 7, color: "#b45309", fillColor: "#f59e0b", fillOpacity: 0.9 })
      .bindTooltip(t("map.thermes"))
      .addTo(layer);
    for (const zone of zones) {
      L.circle(zone.center, { radius: 1200, color: "#0e7490", weight: 2, fillOpacity: 0.12 }).addTo(layer);
      const badge = document.createElement("div");
      badge.setAttribute("data-zone", zone.name);
      badge.textContent = String(zone.count);
      badge.style.cssText =
        "width:28px;height:28px;border-radius:9999px;background:#155e75;color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #fff";
      const label = t("map.zone", { city: zone.name, count: zone.count });
      L.marker(zone.center, {
        title: label,
        alt: label,
        icon: L.divIcon({ html: badge, className: "", iconSize: [28, 28], iconAnchor: [14, 14] })
      })
        .bindTooltip(label)
        .addTo(layer);
    }
    if (zones.length > 1) {
      map.fitBounds(L.latLngBounds(zones.map((zone) => zone.center)), { padding: [40, 40], maxZoom: 12 });
    } else {
      map.setView(zones[0]?.center ?? BALARUC, 12);
    }
    return () => {
      layer.remove();
      zoom.remove();
    };
  }, [zones, t]);

  if (!hasData) return null;

  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-water-200/70 shadow-sm">
      <div ref={containerRef} className="h-[280px] w-full md:h-[360px]" role="img" aria-label={t("map.aria")} />
      <ul className="divide-y divide-slate-100 bg-white">
        {establishments.map((lodging) => (
          <li key={lodging.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="text-sm text-slate-700">
              <strong className="text-slate-900">{lodging.name}</strong>
              {lodging.city ? ` · ${lodging.city}` : ""}
              {communeZone(lodging.city) ? null : <span className="block text-xs font-semibold text-amber-900">{t("map.outside")}</span>}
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
