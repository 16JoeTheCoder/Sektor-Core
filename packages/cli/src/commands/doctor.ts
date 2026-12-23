import { checkTheme, type ApiResponse, type AuthStatus, type HealthResponse, type PublicPage, type PublicSite } from "@sektor/core";
import { fail, pass, siteUrl, warn, type Args } from "../cli";

/** Read-only checks against a running site. Needs no token. */
export async function doctor(args: Args): Promise<number> {
  const origin = siteUrl(args);
  let problems = 0;
  const check = async (name: string, run: () => Promise<string>): Promise<void> => {
    try {
      pass(`${name}: ${await run()}`);
    } catch (error) {
      problems++;
      const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : "";
      fail(`${name}: ${error instanceof Error ? error.message : String(error)}${cause}`);
    }
  };
  const get = (path: string, headers: Record<string, string> = {}) => fetch(origin + path, { headers, signal: AbortSignal.timeout(15_000) });
  const data = async <T>(path: string): Promise<T> => {
    const response = await get(path);
    const body = (await response.json().catch(() => null)) as ApiResponse<T> | null;
    if (!body) throw new Error(`answered ${response.status} without JSON`);
    if (!body.ok) throw new Error(body.error.message);
    return body.data;
  };
  const expect = (condition: boolean, message: string): void => {
    if (!condition) throw new Error(message);
  };

  console.log(`Checking ${origin}\n`);
  await check("Health check", async () => {
    const health = await data<HealthResponse>("/api/health");
    expect(health.ok && health.db === "ok", `database status is "${health.db}"`);
    return `v${health.version}, DB ok, PBKDF2 ${health.pbkdf2Iters} iters, ${health.installedSectors.length} active sectors`;
  });
  await check("API and database", async () => {
    const status = await data<AuthStatus>("/api/auth/status");
    if (status.needsSetup) warn("No owner yet. Open /admin now and create one before someone else does.");
    return "responding";
  });
  await check("Site content", async () => {
    const site = await data<PublicSite>("/api/public/site");
    expect(site.pages.some((page) => page.slug === "home"), "the home page is not published");
    const failing = checkTheme(site.theme).filter((pair) => !pair.pass);
    expect(failing.length === 0, `theme contrast fails for ${failing.map((pair) => pair.label).join(", ")}`);
    const home = await data<PublicPage>("/api/public/pages/home");
    return `${site.pages.length} published pages, home has ${home.sections.length} sections, theme is readable`;
  });
  await check("Home page", async () => {
    const response = await get("/");
    expect(response.ok, `answered ${response.status}`);
    expect((response.headers.get("Content-Type") ?? "").includes("text/html"), "did not return HTML");
    return `${response.status} in HTML`;
  });
  await check("Admin API is private", async () => {
    const response = await get("/api/pages");
    expect(response.status === 401, `answered ${response.status} without a sign-in; expected 401`);
    return "asks for a sign-in";
  });
  await check("Agent endpoint", async () => {
    const [read, call] = await Promise.all([get("/mcp"), fetch(`${origin}/mcp`, { method: "POST", body: "{}", signal: AbortSignal.timeout(15_000) })]);
    expect(read.status === 405, `GET /mcp answered ${read.status}; expected 405`);
    expect(call.status === 401, `POST /mcp without a token answered ${call.status}; expected 401`);
    return "POST only, token required";
  });
  await check("llms.txt", async () => {
    const response = await get("/llms.txt");
    const text = await response.text();
    expect(response.ok && text.startsWith("# "), `answered ${response.status}`);
    return `${text.split("\n").filter((line) => line.startsWith("- ")).length} entries`;
  });
  if (origin.startsWith("http:") && !/\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|$)/.test(origin)) warn("This site is served over http. Sessions are only protected over https.");
  console.log(problems ? `\n${problems} ${problems === 1 ? "check" : "checks"} failed.` : "\nEverything looks healthy.");
  return problems ? 1 : 0;
}
