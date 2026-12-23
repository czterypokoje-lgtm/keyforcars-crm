'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useCalendarController } from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/react/daygrid';
import interactionPlugin from '@fullcalendar/react/interaction';
import listPlugin from '@fullcalendar/react/list';
import multiMonthPlugin from '@fullcalendar/react/multimonth';
import timeGridPlugin from '@fullcalendar/react/timegrid';
import nlLocale from '@fullcalendar/react/locales/nl';
import enGbLocale from '@fullcalendar/react/locales/en-gb';
import { differenceInCalendarDays } from 'date-fns';
import { Calendar as CalendarIcon, CalendarSync, ChevronLeft, ChevronRight, Plus, Settings, XIcon } from 'lucide-react';
import { EventCalendarViews } from '@/components/calendar/event-calendar-views';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { usePreviewLanguage } from '../PreviewLanguage';
import { agendaEntryKind } from '@/lib/agendaEntryParse';
import { amsterdamParts, amsterdamToday, minutesToTime, timeToMinutes, isoWeekday } from '@/lib/amsterdamTime';
import type { WorkshopAppointment, WorkshopExternalEvent, WorkshopSettings } from '@/lib/workshopAgenda';
import { apiError, calendarText } from './calendarText';
import { AppointmentDetailDialog, ExternalEventDialog, NewAppointmentDialog } from './AppointmentDialogs';
import { GoogleCalendarImport } from './GoogleCalendarImport';
import { WorkshopSettingsSheet } from './WorkshopSettingsSheet';

/*
 * The Studio Admin Aria calendar (src/app/(main)/dashboard/calendar), ported
 * as-is: same header (range title, days and event count, calendar select,
 * prev/today/next, view select, add button) and the same FullCalendar views
 * component. The data and the calendar list come from the CRM instead of the
 * demo events. Monday-first, 24-hour, Europe/Amsterdam.
 *
 * Entries imported from another calendar (migration 0147) are drawn next to
 * the appointments in a neutral colour, as they were written: all-day lines,
 * overlaps and all. They are read-only and are no appointments, so they do not
 * count in the header and cannot be dragged.
 */

const plugins = [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin, multiMonthPlugin];
const TIME_FORMAT = { hour: '2-digit', minute: '2-digit', hour12: false } as const;
const EXTERNAL_PREFIX = 'ext-';
/*
 * Imported entries are tinted by what they are about, light with dark text, so
 * a full month stays readable and the real appointments (the calendar's own
 * solid colour) stand out among them.
 */
const KIND_STYLE = {
  job: { color: '#dbeafe', contrastColor: '#1e3a8a' },
  off: { color: '#fde68a', contrastColor: '#78350f' },
  note: { color: '#e5e7eb', contrastColor: '#374151' },
} as const;
const IMPORT_NOTE = 'Google Agenda: ';
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export default function WorkshopCalendar({ initialSettings, canEdit, today: serverToday }: {
  initialSettings: WorkshopSettings | null; canEdit: boolean; today: string;
}) {
  const controller = useCalendarController();
  const { english } = usePreviewLanguage();
  const text = calendarText(english);
  const views = [
    { value: 'dayGridMonth', label: text.month },
    { value: 'timeGridWeek', label: text.week },
    { value: 'timeGridDay', label: text.day },
  ];
  const [settings, setSettings] = useState(initialSettings);
  const [selectedCalendar, setSelectedCalendar] = useState('all');
  const [range, setRange] = useState<{ start: string; end: string } | null>(null);
  const [dateInfo, setDateInfo] = useState({ title: '', days: 0, start: 0, end: 0 });
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; appointments: WorkshopAppointment[]; external: WorkshopExternalEvent[]; error: boolean }>({ key: '', appointments: [], external: [], error: false });
  const [showImported, setShowImported] = useState(true);
  const [draft, setDraft] = useState<{ date: string; time: string } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedExternalId, setSelectedExternalId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [notice, setNotice] = useState('');

  const loadKey = range ? `${range.start}|${range.end}|${reload}` : '';
  useEffect(() => {
    if (!range) return;
    const ctrl = new AbortController();
    fetch(`/api/admin/workshop/appointments?${new URLSearchParams({ from: range.start, to: range.end })}`, { signal: ctrl.signal, cache: 'no-store' })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error(String(r.status))))
      .then((body: { appointments: WorkshopAppointment[]; externalEvents?: WorkshopExternalEvent[] }) => setLoaded({ key: loadKey, appointments: body.appointments, external: body.externalEvents ?? [], error: false }))
      .catch((error) => { if (error.name !== 'AbortError') setLoaded((prev) => ({ ...prev, key: loadKey, error: true })); });
    return () => ctrl.abort();
  }, [loadKey, range]);

  useEffect(() => {
    if (initialSettings) return;
    fetch('/api/admin/workshop/settings', { cache: 'no-store' })
      .then((r) => r.ok ? r.json() : null)
      .then((next: WorkshopSettings | null) => { if (next) setSettings(next); })
      .catch(() => undefined);
  }, [initialSettings]);

  const calendars = useMemo(() => [
    { value: 'all', label: text.allCalendars },
    ...(settings?.calendars ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: c.name })),
  ], [settings, text.allCalendars]);
  const calendarById = useMemo(() => new Map((settings?.calendars ?? []).map((c) => [c.id, c])), [settings]);
  const serviceById = useMemo(() => new Map((settings?.services ?? []).map((s) => [s.id, s])), [settings]);

  const visible = useMemo(() => loaded.appointments.filter((a) => a.status !== 'geannuleerd'
    && (selectedCalendar === 'all' || a.calendar_id === selectedCalendar)), [loaded.appointments, selectedCalendar]);
  const eventCount = visible.filter((a) => {
    const start = Date.parse(a.starts_at);
    return start >= dateInfo.start && start < dateInfo.end;
  }).length;
  // An imported line that was also booked as a real appointment (its note starts with the line) is shown once, as the appointment.
  const imported = useMemo(() => {
    if (!showImported) return [];
    const booked = new Set(visible.filter((a) => a.notes?.startsWith(IMPORT_NOTE))
      .map((a) => `${amsterdamParts(a.starts_at).day}|${oneLine(a.notes!.slice(IMPORT_NOTE.length).split('\n')[0])}`));
    if (!booked.size) return loaded.external;
    return loaded.external.filter((e) => !booked.has(`${amsterdamParts(e.starts_at).day}|${oneLine(e.title)}`));
  }, [showImported, loaded.external, visible]);
  const importedCount = imported.filter((e) => Date.parse(e.ends_at) > dateInfo.start && Date.parse(e.starts_at) < dateInfo.end).length;
  const importedAllDay = imported.some((e) => e.all_day);

  const events = useMemo(() => [
    ...imported.map((e) => ({
      id: `${EXTERNAL_PREFIX}${e.id}`,
      // On the tile: the line exactly as it was typed, so it reads and sorts like the calendar staff know.
      // The detail window is where it is split into car, plate, phone and price.
      title: e.title,
      // An all-day entry runs from local midnight to local midnight; the calendar wants plain dates for it.
      ...(e.all_day
        ? { start: amsterdamParts(e.starts_at).day, end: amsterdamParts(e.ends_at).day, allDay: true }
        // 'block': in the month view a timed entry gets the same bar as an all-day one, not a bare line of text.
        : { start: e.starts_at, end: e.ends_at, display: 'block' }),
      ...KIND_STYLE[agendaEntryKind(e.title)],
      editable: false,
    })),
    ...visible.map((a) => {
      const service = serviceById.get(a.service_id);
      const car = [a.vehicle_make, a.vehicle_model].filter(Boolean).join(' ');
      const who = car || (a.customer_name.startsWith('Onbekend') ? '' : a.customer_name);
      return {
        id: a.id,
        title: [service ? (english ? service.name_en : service.name_nl) : a.customer_name, service ? who : ''].filter(Boolean).join(' · '),
        start: a.starts_at,
        end: a.ends_at,
        display: 'block',
        // Without a colour a block is white text on nothing; the fallback is the default calendar colour of 0104.
        color: calendarById.get(a.calendar_id)?.color ?? '#2563eb',
        editable: canEdit && ['gepland', 'bevestigd'].includes(a.status),
      };
    }),
    // Closures (whole workshop) and blocks (one calendar) as background events.
    ...(settings?.closures ?? []).filter((c) => selectedCalendar === 'all' || !c.calendar_id || c.calendar_id === selectedCalendar).map((c) => ({
      id: `closure-${c.id}`,
      title: c.reason ?? (c.calendar_id ? `${text.blocked} · ${calendarById.get(c.calendar_id)?.name ?? ''}` : text.closed),
      start: c.starts_at,
      end: c.ends_at,
      display: 'background',
    })),
  ], [imported, visible, settings, selectedCalendar, serviceById, calendarById, english, canEdit, text.blocked, text.closed]);

  // Opening hours from the CRM; FullCalendar counts Sunday as 0.
  const businessHours = useMemo(() => (settings?.hours ?? []).filter((h) => !h.closed && h.open_time && h.close_time)
    .map((h) => ({ daysOfWeek: [h.weekday % 7], startTime: h.open_time!, endTime: h.close_time! })), [settings]);
  const slotBounds = useMemo(() => {
    const open = businessHours.map((h) => timeToMinutes(h.startTime));
    const close = businessHours.map((h) => timeToMinutes(h.endTime));
    if (!open.length) return { slotMinTime: '07:00:00', slotMaxTime: '20:00:00' };
    return {
      slotMinTime: `${minutesToTime(Math.max(0, Math.min(...open) - 60))}:00`,
      slotMaxTime: `${minutesToTime(Math.min(23 * 60 + 59, Math.max(...close) + 60))}:00`,
    };
  }, [businessHours]);

  const flash = (message: string) => { setNotice(message); setTimeout(() => setNotice(''), 4000); };
  const newAt = (date: string, time?: string) => {
    if (!canEdit) return;
    const today = amsterdamToday();
    if (date < today) return;
    const hours = settings?.hours.find((h) => h.weekday === isoWeekday(date));
    setDraft({ date, time: time ?? (hours?.open_time ?? '09:00') });
  };
  const selected = selectedId ? loaded.appointments.find((a) => a.id === selectedId) ?? null : null;
  const selectedExternal = selectedExternalId ? loaded.external.find((e) => e.id === selectedExternalId) ?? null : null;
  const status = !range || loaded.key !== loadKey ? 'loading' : loaded.error ? 'error' : 'ready';

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col overflow-hidden rounded-md border">
        <div className="bg-sidebar text-sidebar-foreground flex flex-col gap-4 border-b p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 shrink-0 flex-col gap-1">
            <div className="text-lg leading-none font-medium capitalize" data-testid="calendar-title">{dateInfo.title}</div>
            <p className="text-muted-foreground text-sm" data-testid="calendar-count">
              {text.days(dateInfo.days)} - {text.appointments(eventCount)}{importedCount > 0 && ` - ${text.importedCount(importedCount)}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select value={selectedCalendar} onValueChange={setSelectedCalendar}>
              <SelectTrigger className="w-full sm:w-44" aria-label={text.calendar} data-testid="calendar-filter">
                <CalendarIcon />
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectGroup>
                  {calendars.map((calendar) => (
                    <SelectItem key={calendar.value} value={calendar.value}>{calendar.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {(loaded.external.length > 0 || !showImported) && (
              <Button variant={showImported ? 'secondary' : 'outline'} aria-pressed={showImported} data-testid="imported-toggle"
                onClick={() => setShowImported((on) => !on)}>
                {text.imported}
              </Button>
            )}
            <ButtonGroup>
              <Button size="icon" variant="outline" onClick={() => controller.prev()} aria-label={text.previous}>
                <ChevronLeft />
              </Button>
              <Button variant="outline" onClick={() => controller.today()}>
                {text.today}
              </Button>
              <Button size="icon" variant="outline" onClick={() => controller.next()} aria-label={text.next}>
                <ChevronRight />
              </Button>
            </ButtonGroup>
            <Select value={controller.view?.type ?? views[0].value} onValueChange={(value) => controller.changeView(value)}>
              <SelectTrigger aria-label={`${text.month} / ${text.week} / ${text.day}`} data-testid="view-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectGroup>
                  {views.map((v) => (
                    <SelectItem key={v.value} value={v.value}>{v.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {canEdit && (
              <>
                <Button onClick={() => newAt(amsterdamParts(controller.getDate?.() ?? Date.now()).day < amsterdamToday() ? amsterdamToday() : amsterdamParts(controller.getDate?.() ?? Date.now()).day)}>
                  <Plus data-icon="inline-start" />
                  {text.newAppointment}
                </Button>
                <Button asChild variant="outline" data-testid="price-list-link">
                  <Link href="/admin/agenda/prijzen">{text.priceList}</Link>
                </Button>
                <Button size="icon" variant="outline" onClick={() => setImportOpen(true)} aria-label={text.google.title} title={text.google.title} data-testid="google-import-open">
                  <CalendarSync />
                </Button>
                <Button size="icon" variant="outline" onClick={() => setSettingsOpen(true)} aria-label={text.settings}>
                  <Settings />
                </Button>
              </>
            )}
          </div>
        </div>

        {imported.length > 0 && (
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2 text-xs" data-testid="calendar-legend">
            <span className="flex items-center gap-1.5"><span className="bg-primary size-2.5 rounded-sm" />{text.legendAppointment}</span>
            {(['job', 'note', 'off'] as const).map((kind) => (
              <span key={kind} className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm" style={{ backgroundColor: KIND_STYLE[kind].color, outline: `1px solid ${KIND_STYLE[kind].contrastColor}33` }} />
                {text.legend[kind]}
              </span>
            ))}
          </div>
        )}
        {!canEdit && <p className="text-muted-foreground border-b px-4 py-2 text-xs">{text.readOnly}</p>}
        {notice && <p role="status" className="border-b px-4 py-2 text-sm">{notice}</p>}
        {status === 'error' && (
          <div role="alert" className="flex items-center gap-3 border-b px-4 py-3 text-sm">
            {text.loadError}<Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>{text.retry}</Button>
          </div>
        )}

        <div aria-busy={status === 'loading'} data-testid="calendar-body">
          <EventCalendarViews
            controller={controller}
            initialView={views[0].value}
            initialDate={serverToday}
            plugins={[...plugins]}
            popoverCloseContent={() => <XIcon className="text-muted-foreground group-hover:text-foreground size-5" />}
            events={events}
            nowIndicator
            timeZone="Europe/Amsterdam"
            locale={english ? enGbLocale : nlLocale}
            firstDay={1}
            eventTimeFormat={TIME_FORMAT}
            slotHeaderFormat={TIME_FORMAT}
            businessHours={businessHours}
            slotMinTime={slotBounds.slotMinTime}
            slotMaxTime={slotBounds.slotMaxTime}
            allDaySlot={importedAllDay}
            navLinks
            // Three lines per day and the rest behind "+n", so a month stays about one screen high.
            dayMaxEvents={3}
            editable={canEdit}
            eventDurationEditable={false}
            datesSet={(info) => {
              setDateInfo({
                title: info.view.title,
                days: differenceInCalendarDays(info.view.currentEnd, info.view.currentStart),
                start: info.view.currentStart.getTime(),
                end: info.view.currentEnd.getTime(),
              });
              setRange({ start: info.start.toISOString(), end: info.end.toISOString() });
            }}
            dateClick={(info) => {
              const at = amsterdamParts(info.date);
              newAt(at.day, info.allDay ? undefined : at.time);
            }}
            eventClick={(info) => {
              if (info.event.id.startsWith('closure-')) return;
              info.jsEvent.preventDefault();
              if (info.event.id.startsWith(EXTERNAL_PREFIX)) { setSelectedExternalId(info.event.id.slice(EXTERNAL_PREFIX.length)); return; }
              setSelectedId(info.event.id);
            }}
            eventDrop={async (info) => {
              const start = info.event.start;
              if (!start) { info.revert(); return; }
              const at = amsterdamParts(start);
              const appointment = loaded.appointments.find((a) => a.id === info.event.id);
              // A drop in month view keeps the original clock time.
              const time = info.view.type === 'dayGridMonth' && appointment ? amsterdamParts(appointment.starts_at).time : at.time;
              const response = await fetch('/api/admin/workshop/appointments', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: info.event.id, action: 'move', date: at.day, time }),
              });
              const body = await response.json().catch(() => null);
              if (!response.ok) { info.revert(); flash(apiError(text, body, response.status)); return; }
              flash(text.moved);
              setReload((n) => n + 1);
            }}
          />
        </div>
      </div>

      {settings && draft && (
        <NewAppointmentDialog key={`${draft.date}-${draft.time}`} initial={draft} settings={settings}
          defaultCalendar={selectedCalendar === 'all' ? '' : selectedCalendar} text={text} english={english}
          onClose={() => setDraft(null)}
          onCreated={(day) => { setDraft(null); flash(text.created); controller.gotoDate?.(day); setReload((n) => n + 1); }} />
      )}
      {settings && selected && (
        <AppointmentDetailDialog appointment={selected} settings={settings} canEdit={canEdit} text={text} english={english}
          onClose={() => setSelectedId(null)}
          onChanged={(message, day) => { flash(message); if (day) controller.gotoDate?.(day); setReload((n) => n + 1); }} />
      )}
      {selectedExternal && (
        <ExternalEventDialog event={selectedExternal} text={text} english={english} canSuggest={canEdit} onClose={() => setSelectedExternalId(null)} />
      )}
      {canEdit && (
        <GoogleCalendarImport open={importOpen} onOpenChange={setImportOpen} text={text} english={english}
          onDone={() => setReload((n) => n + 1)} />
      )}
      {canEdit && settings && (
        <WorkshopSettingsSheet key={settingsOpen ? 'open' : 'closed'} open={settingsOpen} onOpenChange={setSettingsOpen}
          settings={settings} text={text} english={english}
          onSaved={(next) => { setSettings(next); setReload((n) => n + 1); }} />
      )}
    </div>
  );
}
