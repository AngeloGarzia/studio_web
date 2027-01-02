import type { ComponentProps, Ref } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin from "@fullcalendar/interaction";
import multiMonthPlugin from "@fullcalendar/multimonth";
import frLocale from "@fullcalendar/core/locales/fr";

const PLUGINS = [dayGridPlugin, interactionPlugin, multiMonthPlugin];

export type PublicCalendarHandle = FullCalendar;
type Props = Omit<ComponentProps<typeof FullCalendar>, "plugins" | "ref"> & { ref?: Ref<FullCalendar> };

/** Chargé à la demande : FullCalendar ne pèse pas sur le catalogue. */
export default function PublicCalendar(props: Props) {
  return <FullCalendar {...props} locales={[frLocale]} plugins={PLUGINS} />;
}
