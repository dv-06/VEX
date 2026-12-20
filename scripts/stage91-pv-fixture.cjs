// Use only in a disposable guest whose external networking and host mounts
// have already been disabled. This fixture does not provide OS isolation.
const { mkdir, mkdtemp, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const normalSelect = '<option value="annual">Annual</option>';
const choices = {
  unique: normalSelect,
  duplicate: normalSelect + '<option value="duplicate">Annual</option>',
  disabled: '<option disabled value="annual">Annual</option>',
  changed: normalSelect,
  reverted: normalSelect,
  "document-change": normalSelect,
};
const scripts = {
  changed:
    'document.querySelector("button").onclick=()=>{document.querySelector("#period").options[0].value="changed";};',
  reverted:
    'document.querySelector("#period").onchange=(event)=>{event.target.value="quarterly";};',
  "document-change":
    'document.querySelector("button").onclick=()=>{location.assign("/ready");};',
};

function serve(request, response) {
  if (request.method !== "GET") return response.writeHead(405).end();
  const route = new URL(request.url, "http://127.0.0.1");
  if (route.pathname === "/redirect")
    return response.writeHead(302, { Location: "/ready" }).end();
  if (route.pathname === "/timeout") return; // The operator cancels or observes the deadline.
  if (route.pathname === "/ready")
    return response
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end("<title>VEX fixture ready</title><main>VEX fixture ready</main>");
  const scenario = route.searchParams.get("case") ?? "unique";
  if (route.pathname !== "/select" || !Object.hasOwn(choices, scenario))
    return response.writeHead(404).end("Unknown fixture");
  return response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    .end(`<!doctype html><title>VEX select fixture</title>
      <label for="period">Period</label><select id="period">${choices[scenario]}
      <option selected value="quarterly">Quarterly</option></select>
      <button type="button">Change fixture</button><script>${scripts[scenario] ?? ""}</script>`);
}

async function main() {
  if (process.env.VEX_PV_ISOLATED_GUEST !== "1")
    throw Error(
      "Requires a disposable guest with independent network isolation.",
    );
  const root = await mkdtemp(join(tmpdir(), "vex-pv-fixture-"));
  const home = join(root, "home");
  const downloads = join(home, "Downloads");
  const userData = join(root, "user-data");
  await mkdir(downloads, { recursive: true });
  await mkdir(userData);
  await mkdir(join(downloads, "fixture-directory"));
  await writeFile(join(downloads, "fixture.txt"), "Synthetic fixture\n", {
    flag: "wx",
  });
  await writeFile(join(downloads, ".fixture-hidden"), "Synthetic fixture\n", {
    flag: "wx",
  });
  const server = createServer(serve);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  console.log(JSON.stringify({ root, home, downloads, userData, base }));
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { serve };
