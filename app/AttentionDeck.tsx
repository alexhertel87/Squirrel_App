"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Assignment = { id: string; courseId: string; title: string; dueAt: string | null; status: string };
type Course = { id: string; name: string; code: string | null };
type CalendarEvent = { id: string; summary: string; allDay: boolean; start: string; end: string };
type SyllabusSuggestion = { id: string; fileName: string; courseId: string; courseName: string; courseCode: string; title: string; dueAt: string; excerpt: string };
type AttentionItem = { id: string; kind: "late" | "today" | "tomorrow" | "soon" | "conflict"; title: string; detail: string; href: string };

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function relativeLabel(date: Date, now: Date) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((target.getTime() - today.getTime()) / 86400000);
  if (days < 0) return `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} late`;
  if (days === 0) return `today at ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  if (days === 1) return `tomorrow at ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  return date.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "Squirrel! could not check what is coming up.");
  return body;
}

export function AttentionDeck() {
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [courses, setCourses] = useState<Course[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [calendarConnected, setCalendarConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [schoolCheckFailed, setSchoolCheckFailed] = useState(false);
  const [calendarCheckFailed, setCalendarCheckFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [syllabusOpen, setSyllabusOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<SyllabusSuggestion[]>([]);
  const [scanning, setScanning] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    const checkCalendar = async () => {
      const status = await readJson<{ connected: boolean }>(await fetch("/api/calendar/status", { cache: "no-store" }));
      const calendar = status.connected
        ? await readJson<{ events: CalendarEvent[] }>(await fetch("/api/calendar/events", { cache: "no-store" }))
        : { events: [] };
      return { connected: status.connected, events: calendar.events };
    };
    const [school, calendar] = await Promise.allSettled([
      fetch("/api/academic", { cache: "no-store" }).then(readJson<{ assignments: Assignment[]; courses: Course[] }>),
      checkCalendar(),
    ]);
    setSchoolCheckFailed(school.status === "rejected");
    setAssignments(school.status === "fulfilled" ? school.value.assignments : []);
    setCourses(school.status === "fulfilled" ? school.value.courses : []);
    setCalendarCheckFailed(calendar.status === "rejected");
    setCalendarConnected(calendar.status === "fulfilled" && calendar.value.connected);
    setEvents(calendar.status === "fulfilled" ? calendar.value.events : []);
    setLoading(false);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const attention = useMemo(() => {
    const now = new Date();
    const today = dateKey(now);
    const tomorrow = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    const courseMap = new Map(courses.map((course) => [course.id, course]));
    const items: AttentionItem[] = [];

    for (const assignment of assignments) {
      if (!assignment.dueAt || assignment.status === "complete") continue;
      const due = new Date(assignment.dueAt);
      if (!Number.isFinite(due.getTime()) || (due.getTime() - now.getTime()) / 86400000 > 7) continue;
      const key = dateKey(due);
      const kind = due < now ? "late" : key === today ? "today" : key === tomorrow ? "tomorrow" : "soon";
      const course = courseMap.get(assignment.courseId);
      items.push({ id: `assignment:${assignment.id}`, kind, title: assignment.title, detail: `${course?.code || course?.name || "Course"} · ${relativeLabel(due, now)}`, href: "#school" });
    }

    for (const event of events) {
      const start = new Date(event.allDay ? `${event.start}T12:00:00` : event.start);
      if (!Number.isFinite(start.getTime()) || start.getTime() - now.getTime() > 48 * 60 * 60 * 1000) continue;
      const key = dateKey(start);
      const kind = key === today ? "today" : key === tomorrow ? "tomorrow" : "soon";
      items.push({ id: `event:${event.id}`, kind, title: event.summary, detail: event.allDay ? `${key === today ? "Today" : "Tomorrow"} · all day` : relativeLabel(start, now), href: "#calendar" });
    }

    const timed = events.filter((event) => !event.allDay).map((event) => ({ ...event, startMs: Date.parse(event.start), endMs: Date.parse(event.end) })).filter((event) => Number.isFinite(event.startMs) && Number.isFinite(event.endMs));
    for (let left = 0; left < timed.length; left += 1) {
      for (let right = left + 1; right < timed.length; right += 1) {
        const a = timed[left]; const b = timed[right];
        if (a.startMs < b.endMs && b.startMs < a.endMs) {
          const start = new Date(Math.max(a.startMs, b.startMs));
          items.push({ id: `conflict:${a.id}:${b.id}`, kind: "conflict", title: `Don’t double-book: ${a.summary} overlaps ${b.summary}`, detail: start.toLocaleString(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" }), href: "#calendar" });
        }
      }
    }

    const order = { conflict: 0, late: 1, today: 2, tomorrow: 3, soon: 4 };
    return items.sort((a, b) => order[a.kind] - order[b.kind]).slice(0, 10);
  }, [assignments, courses, events]);

  const scanSyllabi = async () => {
    setScanning(true); setMessage("");
    try {
      const result = await readJson<{ suggestions: SyllabusSuggestion[]; filesScanned: number }>(await fetch("/api/academic/syllabus-suggestions", { cache: "no-store" }));
      if (result.filesScanned > 0) {
        setSuggestions(result.suggestions);
        setSyllabusOpen(true);
      } else setMessage("No syllabi to scan yet. Add a syllabus to a course first.");
    } catch { setMessage("Squirrel! couldn't scan your syllabi. Try again in a moment."); }
    finally { setScanning(false); }
  };

  const addSuggestion = async (suggestion: SyllabusSuggestion) => {
    setMessage("");
    try {
      await readJson(await fetch("/api/academic", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resource: "assignment", courseId: suggestion.courseId, title: suggestion.title, dueAt: suggestion.dueAt, status: "not_started", notes: `Suggested from ${suggestion.fileName}; date reviewed before saving.` }) }));
      setSuggestions((current) => current.filter((item) => item.id !== suggestion.id));
      setMessage("Added to your assignments and upcoming deadlines.");
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "That deadline could not be added."); }
  };

  const counts = {
    today: attention.filter((item) => item.kind === "today" || item.kind === "late").length,
    soon: attention.filter((item) => item.kind === "tomorrow" || item.kind === "soon").length,
    conflicts: attention.filter((item) => item.kind === "conflict").length,
  };
  const checkComplete = !loading && !schoolCheckFailed && !calendarCheckFailed;

  return <section className="attentionDeck" id="upcoming-deadlines" aria-label="Deadlines and calendar warnings" aria-busy={loading}>
    <header className="attentionHeader">
      <div><p className="eyebrow">Upcoming Deadlines</p><h2>Assignments and events that need attention</h2></div>
      <div className="attentionActions">
        <button className="quietButton" type="button" onClick={() => void refresh()} disabled={loading}>{loading ? "Checking…" : "Check Again"}</button>
        <button type="button" onClick={() => void scanSyllabi()} disabled={scanning}>{scanning ? "Scanning…" : "Scan Syllabus Files"}</button>
        <a className="syllabusLink" href="#add-syllabus">Add A Syllabus</a>
      </div>
    </header>
    {checkComplete && attention.length > 0 && <div className="attentionCounts"><article><span>Today or late</span><strong>{counts.today}</strong></article><article><span>Next seven days</span><strong>{counts.soon}</strong></article>{calendarConnected && <article data-alert={counts.conflicts > 0}><span>Calendar collisions</span><strong>{counts.conflicts}</strong></article>}</div>}
    {!loading && schoolCheckFailed && <p className="attentionNote" role="status">School deadlines couldn't be checked. Try Check Again.</p>}
    {!loading && calendarCheckFailed && <p className="attentionNote" role="status">Google Calendar couldn't be checked. <a className="syllabusLink" href="#calendar">Open Calendar</a></p>}
    {checkComplete && !calendarConnected && <p className="attentionNote">Google Calendar is not connected. Only school deadlines were checked.</p>}
    {message && <p className="brainMessage" role="status">{message}</p>}
    {checkComplete && attention.length === 0 ? <p className="attentionEmpty">{calendarConnected ? "No urgent items found." : "No upcoming school deadlines found."}</p> : !loading && attention.length > 0 && <div className="attentionList">{attention.map((item) => <a href={item.href} className="attentionItem" data-kind={item.kind} key={item.id}><span>{item.kind === "late" ? "Late" : item.kind === "today" ? "Today" : item.kind === "tomorrow" ? "Tomorrow" : item.kind === "conflict" ? "Conflict" : "Soon"}</span><div><strong>{item.title}</strong><small>{item.detail}</small></div><em>Open</em></a>)}</div>}
    {syllabusOpen && <div className="modalBackdrop" role="presentation"><section className="syllabusModal" role="dialog" aria-modal="true" aria-label="Review syllabus deadlines"><div className="modalHeading"><div><p className="eyebrow">Review Before Saving</p><h2>Possible syllabus deadlines</h2><p>Squirrel! found these possible dates in your files. Check each title and date before adding it to your assignments.</p></div><button className="iconButton" type="button" aria-label="Close" onClick={() => setSyllabusOpen(false)}>×</button></div>{suggestions.length === 0 ? <div className="attentionEmpty"><strong>No deadline suggestions found.</strong><p>Text-based PDF and PowerPoint files can be searched. Scanned image-only PDFs are not supported yet.</p></div> : <div className="syllabusSuggestions">{suggestions.map((suggestion) => <article key={suggestion.id}><div><span>{suggestion.courseCode || suggestion.courseName}</span><input aria-label="Deadline title" value={suggestion.title} onChange={(event) => setSuggestions((current) => current.map((item) => item.id === suggestion.id ? { ...item, title: event.target.value } : item))} /><input aria-label="Deadline date and time" type="datetime-local" value={suggestion.dueAt} onChange={(event) => setSuggestions((current) => current.map((item) => item.id === suggestion.id ? { ...item, dueAt: event.target.value } : item))} /><small>{suggestion.excerpt}</small></div><div><button type="button" onClick={() => void addSuggestion(suggestion)}>Add Assignment</button><button className="quietButton" type="button" onClick={() => setSuggestions((current) => current.filter((item) => item.id !== suggestion.id))}>Ignore</button></div></article>)}</div>}</section></div>}
  </section>;
}
