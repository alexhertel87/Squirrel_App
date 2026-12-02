import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import JSZip from "jszip";

async function render(pathname = "/", headers = { accept: "text/html" }) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request(`http://localhost${pathname}`, {
      headers,
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the public Squirrel welcome page", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Squirrel!<\/title>/i);
  assert.match(html, /See one clear next step at a time\./);
  assert.match(html, /Squirrel! is a free web app/);
  assert.match(html, /Keep the exact medication type and dose together\./);
  assert.match(html, /Designed to make planning, starting, and finishing tasks easier\./);
  assert.match(html, /Let Squirrel! remember the details and show you what comes next\./);
  assert.match(html, /Sign in to Squirrel/);
  assert.match(html, /Your information stays private to your account/);
  assert.doesNotMatch(html, /Demo Mode/);
});

test("server-renders the protected Squirrel dashboard for a signed-in user", async () => {
  const response = await render("/dashboard", {
    accept: "text/html",
    "oai-authenticated-user-id": "test-user",
    "oai-authenticated-user-email": "alex@example.com",
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Choose one clear next step\./);
  assert.match(html, /Save tasks and reminders before you forget them\./);
  assert.match(html, /Tasks, schedules, medications, classes, files, and reminders in one place\./);
  assert.match(html, /Quick Capture/);
  assert.match(html, /aria-label="Search from the header"/);
  assert.match(html, /href="#today" aria-current="location"/);
  assert.match(html, /aria-label="Calendar and deadlines"/);
  assert.match(html, /id="quick-view"[^>]+inert=""/);
  assert.match(html, /Save To Inbox/);
  assert.match(html, /Save first and organize later\./);
  assert.match(html, /Recommended Next Task/);
  assert.match(html, /Starts a 25-minute timer and hides other dashboard items\./);
  assert.match(html, /Current Recommendation/);
  assert.match(html, /Assignments and events that need attention/);
  assert.match(html, /href="#add-syllabus">Add A Syllabus/);
  assert.match(html, /I’m Stuck/);
  assert.match(html, /Task Inbox/);
  assert.match(html, /Low-Energy Day/);
  assert.match(html, /Plan For Today/);
  assert.match(html, /Connect Google Calendar/);
  assert.match(html, /Add or change plans/);
  assert.match(html, /Manage Google Calendar events/);
  assert.doesNotMatch(html, /Schedule &amp; Deadlines|Due Dates &amp; Deadlines/);
  assert.match(html, /Quick View/);
  assert.match(html, /Keep courses, assignments, and lecture files together\./);
  assert.match(html, /ADHD &amp; Rejection Sensitivity Tips/);
  assert.doesNotMatch(html, /react-loading-skeleton|codex-preview|Your site is taking shape/i);
  assert.doesNotMatch(html, /Demo Mode/);
  const visibleText = html.replace(/<[^>]+>/g, " ");
  assert.doesNotMatch(visibleText, /Minimum Viable Day|Acorn Pile|one-acorn engine|next-acorn suggestion|Squirrel! Mode|Sidebox/i);
});

test("uploads and scans a course syllabus even without syllabus in its name", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const migrations = new URL("../drizzle/", import.meta.url);
  const migrationsBeforeSyllabus = readdirSync(migrations).filter((name) => /^000[0-3]_.*\.sql$/.test(name)).sort();
  for (const name of migrationsBeforeSyllabus) {
    sqlite.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  sqlite.exec(`
    INSERT INTO terms (id, user_id, name, start_date, created_at, updated_at)
      VALUES ('term', 'owner', 'Fall term', '2026-08-15', 1, 1);
    INSERT INTO courses (id, user_id, term_id, name, created_at, updated_at)
      VALUES ('course', 'owner', 'term', 'Example course', 1, 1);
    INSERT INTO course_files (id, user_id, course_id, file_name, object_key, content_type, size_bytes, search_text, uploaded_at)
      VALUES ('legacy', 'owner', 'course', 'syllabus.pdf', 'old', 'application/pdf', 100, 'Quiz due September 2.', 1);
  `);
  sqlite.exec(readFileSync(new URL("0004_label_syllabi.sql", migrations), "utf8"));
  const stored = new Map();
  const env = {
    DB: { prepare: (sql) => ({
      bind: (...params) => ({
        all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
        first: async () => sqlite.prepare(sql).get(...params),
        run: async () => sqlite.prepare(sql).run(...params),
      }),
    }) },
    FILES: {
      put: async (key, stream) => stored.set(key, await new Response(stream).arrayBuffer()),
      delete: async (key) => stored.delete(key),
    },
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
  };
  const { default: worker } = await import("../dist/server/index.js");
  const request = (path, user = "owner", init = {}) => worker.fetch(new Request("http://localhost" + path, {
    ...init, headers: { "oai-authenticated-user-id": user, "oai-authenticated-user-email": user + "@example.com" },
  }), env, { waitUntil() {}, passThroughOnException() {} });

  const zip = new JSZip();
  zip.file("ppt/slides/slide1.xml", "<a:t>Project due August 28th. Quiz due 10/07.</a:t>");
  const bytes = await zip.generateAsync({ type: "uint8array" });
  const body = new FormData();
  body.set("courseId", "course");
  body.set("kind", "syllabus");
  body.set("file", new File([bytes], "Course Outline.pptx"));
  const upload = await request("/api/academic/files", "owner", { method: "POST", body });
  assert.equal(upload.status, 201, await upload.clone().text());
  assert.equal(stored.size, 1);

  const school = await (await request("/api/academic")).json();
  assert.equal(school.files.find((file) => file.fileName === "Course Outline.pptx").isSyllabus, 1);
  assert.equal(school.files.find((file) => file.id === "legacy").isSyllabus, 0);
  const scan = await (await request("/api/academic/syllabus-suggestions")).json();
  assert.equal(scan.filesScanned, 2);
  assert.ok(scan.suggestions.some((item) => item.fileName === "Course Outline.pptx" && item.dueAt === "2026-08-28T23:59"));
  assert.ok(scan.suggestions.some((item) => item.fileName === "Course Outline.pptx" && item.dueAt === "2026-10-07T23:59"));
  assert.ok(scan.suggestions.some((item) => item.fileName === "syllabus.pdf"));
  assert.deepEqual(await (await request("/api/academic/syllabus-suggestions", "other-user")).json(), { suggestions: [], filesScanned: 0 });
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM assignments").get().count, 0);
  const { title, dueAt, courseId } = scan.suggestions[0];
  const save = await request("/api/academic", "owner", {
    method: "POST",
    body: JSON.stringify({ resource: "assignment", title, dueAt, courseId }),
  });
  assert.equal(save.status, 201, await save.clone().text());
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM assignments").get().count, 1);
});

test("calendar status stays safely unavailable until Google credentials are configured", async () => {
  const response = await render("/api/calendar/status", {
    accept: "application/json",
    "oai-authenticated-user-id": "test-user",
    "oai-authenticated-user-email": "alex@example.com",
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    configured: false,
    connected: false,
    scope: "https://www.googleapis.com/auth/calendar.events.owned",
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("calendar API rejects an unsigned-in request", async () => {
  const response = await render("/api/calendar/status", {
    accept: "application/json",
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "squirrel_sign_in_required");
});

test("private app APIs reject unsigned-in requests", async () => {
  for (const path of ["/api/academic", "/api/profile", "/api/acorns", "/api/acorns/suggest", "/api/calibration", "/api/medications", "/api/insights", "/api/search?q=lecture", "/api/privacy/export", "/api/academic/files/search?q=lecture", "/api/academic/syllabus-suggestions"]) {
    const response = await render(path, { accept: "application/json" });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, "squirrel_sign_in_required");
  }
});
