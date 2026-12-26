// Lean live smoke test for the blank sektor-core starter Worker.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = join(root, "apps/sektor");

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function withWorker(run) {
  if (!existsSync(join(appDir, "dist/server/wrangler.json"))) {
    throw new Error("Build first: corepack pnpm -r build");
  }
  const port = await freePort();
  const inspectorPort = await freePort();
  const state = mkdtempSync(join(tmpdir(), "sektor-core-state-"));
  let log = "";
  const isWin = process.platform === "win32";
  const wranglerArgs = [
    "wrangler", "dev",
    "--port", String(port),
    "--inspector-port", String(inspectorPort),
    "--ip", "127.0.0.1",
    "--persist-to", state,
    "--show-interactive-dev-session=false",
  ];
  const child = isWin
    ? spawn("cmd.exe", ["/c", "npx", ...wranglerArgs], {
        cwd: appDir,
        env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      })
    : spawn("npx", wranglerArgs, {
        cwd: appDir,
        detached: true,
        env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      });
  child.stdout.on("data", (chunk) => (log += chunk));
  child.stderr.on("data", (chunk) => (log += chunk));
  const stop = () => {
    try {
      if (isWin && child.pid) execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch { /* already gone */ }
    try { rmSync(state, { recursive: true, force: true }); } catch { /* windows lock */ }
  };
  const onSignal = () => { stop(); process.exit(130); };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      try { if ((await fetch(`${base}/api/auth/status`)).ok) break; } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error(`Worker did not start.\n${log.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return await run({ base });
  } catch (error) {
    console.error(log.split("\n").filter((line) => /error|exception/i.test(line)).slice(-15).join("\n"));
    throw error;
  } finally {
    stop();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}`);
    throw error;
  }
};

await withWorker(async ({ base }) => {
  let cookie = "";
  const call = async (method, path, body, { headers = {} } = {}) => {
    const h = { Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers };
    const init = { method, headers: h, redirect: "manual" };
    if (body !== undefined) {
      h["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(base + path, init);
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, res, text, json, data: json?.data };
  };

  await check("GET /api/health -> 200 with PBKDF2 25000", async () => {
    const r = await call("GET", "/api/health");
    assert.equal(r.status, 200);
    assert.equal(r.json?.ok, true);
    assert.equal(r.data.ok, true);
    assert.equal(r.data.db, "ok");
    assert.equal(r.data.pbkdf2Iters, 25000);
    assert.equal(r.data.version, "2.4.0");
  });

  await check("GET / -> 200 renders starter home copy and 0 KB admin/React JS", async () => {
    const r = await fetch(`${base}/`);
    const text = await r.text();
    assert.equal(r.status, 200);
    assert.match(text, /Welcome to My Site/);
    assert.match(text, /Powered by Sektor/);
    assert.doesNotMatch(text, /\{\{facts\./, "unresolved fact token leaked");
    assert.doesNotMatch(text, /astro-island/, "public page hydrated an island");
    assert.doesNotMatch(text, /recharts|react-dom|AdminApp|LeadFormsAdminPanel/i);
    for (const match of text.matchAll(/(?:src|href)="(\/_astro\/[^"]+\.js)"/g)) {
      const asset = join(appDir, "dist/client", match[1]);
      if (!existsSync(asset)) continue;
      const code = readFileSync(asset, "utf8");
      assert.doesNotMatch(code, /recharts|react-dom|react\/jsx-runtime|LeadFormsAdminPanel|AdminApp/i, `${match[1]} leaks admin code`);
    }
  });

  await check("GET /admin -> 200", async () => {
    const r = await call("GET", "/admin");
    assert.equal(r.status, 200);
    assert.match(r.text, /<div id="admin">/);
  });

  await check("GET /api/auth/status needsSetup -> POST /api/auth/setup -> GET /api/auth/me 200", async () => {
    const status = await call("GET", "/api/auth/status");
    assert.equal(status.status, 200);
    assert.equal(status.data.needsSetup, true);
    const setup = await call("POST", "/api/auth/setup", {
      name: "Owner",
      email: "owner@example.test",
      password: "correct horse battery",
    });
    assert.equal(setup.status, 201, setup.text.slice(0, 400));
    assert.equal(setup.json?.ok, true);
    assert.equal(setup.data.role, "owner");
    assert.ok(cookie, "setup should create a session cookie");
    const me = await call("GET", "/api/auth/me");
    assert.equal(me.status, 200, me.text.slice(0, 400));
    assert.equal(me.data.email, "owner@example.test");
  });

  await check("?sektor_preview=1 wires the preview bridge and SEKTOR preview route", async () => {
    const page = await call("GET", "/?sektor_preview=1");
    assert.equal(page.status, 200);
    assert.match(page.text, /sektor-preview/);
    assert.match(page.text, /data-section-id="hero"/);
    const preview = await fetch(`${base}/preview/home`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie },
      body: JSON.stringify({
        sections: [{
          id: "hero", type: "hero",
          props: { eyebrow: "Preview", headline: "Preview headline", subhead: "Preview subhead", cta_label: "Go", cta_href: "/admin", hero_image: { url: "", alt: "" } },
        }],
        facts: { site_name: "My Site", site_tagline: "Powered by Sektor", contact_email: "hello@example.com" },
      }),
    });
    const html = await preview.text();
    assert.equal(preview.status, 200, html.slice(0, 400));
    assert.match(html, /Preview headline/);
    assert.match(html, /data-f="\/headline"/);
  });

  await check("GET /api/sectors/registry -> 200 with all 19 Sectors", async () => {
    const r = await call("GET", "/api/sectors/registry");
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.equal(r.data.sectors.length, 19);
    const slugs = r.data.sectors.map((sector) => sector.slug);
    for (const slug of ["dealer-locator", "faq-builder", "lead-forms", "product-catalogue", "seo-pack", "testimonials", "next-pass"]) assert.ok(slugs.includes(slug), slug);
  });

  await check("GET /api/versions/status -> 200 resolves upstream 16JoeTheCoder/Sektor manifest", async () => {
    const r = await call("GET", "/api/versions/status?force=1");
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.equal(r.data.currentVersion, "2.4.0");
    assert.match(r.data.latestVersion, /^2\.(?:[4-9]|\d{2,})\.\d+/, `latest ${r.data.latestVersion}`);
    assert.ok(Array.isArray(r.data.releases) && r.data.releases.some((entry) => entry.tag === "v2.4.0"));
    assert.ok((r.data.latestRelease?.notes ?? []).length > 0, "release notes did not come from the upstream manifest");
  });

  console.log(`\nStarter smoke passed: ${passed} checks.`);
});
