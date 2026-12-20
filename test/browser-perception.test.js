const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { BrowserCDPBackend } = require("../app/agent/browser-cdp");

function hasInstalledChromium() {
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vex-bin-check-"));
    const cdp = new BrowserCDPBackend({ profileDir: tmp });
    try {
      cdp.resolveBrowserBinary();
      return true;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } catch {
    return false;
  }
}

async function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    res.setHeader("Content-Type", "text/html; charset=utf-8");

    if (urlPath === "/") {
      const navLinks = Array.from(
        { length: 110 },
        (_, i) => `<a href="/nav-${i}">Menu ${i}</a>`,
      ).join("");
      res.end(`<!doctype html>
<html>
<head>
  <title>Fixture Catalog</title>
  <style>
    body { margin: 0; font-family: sans-serif; }
    nav { display: flex; flex-wrap: wrap; gap: 4px; padding: 8px; }
    .card-grid { display: flex; gap: 20px; padding: 16px; }
    .movie-card {
      position: relative;
      width: 220px;
      height: 280px;
      border: 1px solid #333;
      cursor: pointer;
    }
    .sibling-badge {
      position: absolute;
      left: 50px;
      top: 90px;
      width: 120px;
      height: 100px;
      background: rgba(220, 40, 40, 0.92);
      color: #fff;
      z-index: 5;
      pointer-events: auto;
    }
    .card-wrapper { position: relative; width: 220px; height: 280px; }
    .hover-card:hover { cursor: pointer; }
    .plain-card { padding: 12px; border: 1px solid #ccc; }
    .spacer { height: 1150px; }
  </style>
</head>
<body>
  <nav>${navLinks}</nav>
  <main>
    <div id="static-info" class="plain-card">Release Notes 2026 — Not Interactive</div>

    <div class="card-grid">
      <div class="card-wrapper">
        <div
          id="multi-child-card"
          class="movie-card"
          onclick="location.href='/movie/starlight-odyssey'"
        >
          <div class="poster"><img alt="Starlight Odyssey Poster" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="180" height="120" /></div>
          <span class="lang">EN</span>
          <h3>Starlight Odyssey</h3>
          <p class="genre">Sci-Fi</p>
          <div class="actions">
            <button type="button" id="trailer-btn" onclick="event.stopPropagation(); window.__trailerClicked = true; document.getElementById('trailer-status').textContent='TRAILER_OPENED';">Watch Trailer</button>
          </div>
        </div>
        <div class="sibling-badge">TOP RATED</div>
      </div>

      <div
        id="hover-only-card"
        class="hover-card"
        style="width:200px;height:140px;border:1px solid #555;"
        onclick="location.href='/product/hover-desk-lamp'"
      >
        <div><span>Hover Lamp Special</span></div>
      </div>

      <div id="dup-1" style="cursor:pointer;width:160px;height:80px;" onclick="document.getElementById('dup-out').textContent='dup1'">
        <h4>Studio Headphones</h4>
      </div>
      <div id="dup-2" style="cursor:pointer;width:160px;height:80px;" onclick="document.getElementById('dup-out').textContent='dup2'">
        <h4>Studio Headphones</h4>
      </div>
    </div>

    <div id="shadow-host"></div>
    <button id="removable-btn" onclick="this.textContent='CLICKED'">Volatile Action</button>
    <div id="trailer-status"></div>
    <div id="dup-out"></div>
    <div class="spacer">Scroll spacer</div>

    <div
      id="below-fold-card"
      class="movie-card"
      onclick="location.href='/movie/below-fold-hit'"
    >
      <div class="poster"><div class="badge">NEW</div></div>
      <h3>Below Fold Horizon</h3>
      <p>Drama</p>
      <span>2h 10m</span>
    </div>
  </main>
  <script>
    const host = document.getElementById('shadow-host');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button id="shadow-save-btn">Save From Shadow</button>';
    root.getElementById('shadow-save-btn').addEventListener('click', () => {
      document.getElementById('trailer-status').textContent = 'SHADOW_SAVED';
    });
  </script>
</body>
</html>`);
      return;
    }

    if (urlPath === "/movie/starlight-odyssey") {
      res.end(
        `<!doctype html><html><head><title>Starlight Odyssey Details</title></head><body><h1>Starlight Odyssey</h1><p>Verified detail page</p></body></html>`,
      );
      return;
    }

    if (urlPath === "/movie/below-fold-hit") {
      res.end(
        `<!doctype html><html><head><title>Below Fold Horizon Details</title></head><body><h1>Below Fold Horizon</h1><p>Scrolled card clicked cleanly</p></body></html>`,
      );
      return;
    }

    if (urlPath === "/product/hover-desk-lamp") {
      res.end(
        `<!doctype html><html><head><title>Hover Lamp</title></head><body><h1>Hover Lamp Special</h1></body></html>`,
      );
      return;
    }

    if (urlPath === "/bms-home") {
      res.end(`<!doctype html>
<html>
<head>
  <title>BookMyShow Fixture</title>
  <style>
    .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.75); z-index: 50; display:flex; align-items:center; justify-content:center; }
    .modal-box { background: #fff; padding: 20px; width: 320px; }
    .poster-card { cursor: pointer; width: 220px; height: 280px; border: 1px solid #444; position: relative; }
    .promo-pill { position: absolute; left: 40px; top: 90px; width: 140px; height: 80px; background: #111; color: #fff; }
  </style>
</head>
<body>
  <div id="city-modal" class="modal-backdrop" role="dialog" aria-modal="true">
    <div class="modal-box">
      <h2>Select your region</h2>
      <button onclick="document.getElementById('city-modal').remove()">Bengaluru</button>
    </div>
  </div>
  <div style="height:950px;">Recommended Movies Section</div>
  <div class="poster-card" onclick="location.href='/bms-movie-doomsday'">
    <div class="img-wrap"><img alt="Avengers: Doomsday" /></div>
    <div class="promo-pill">8.8/10 Votes</div>
    <h3>Avengers: Doomsday</h3>
    <p>Action / Sci-Fi</p>
    <span>UA13+</span>
  </div>
</body>
</html>`);
      return;
    }

    if (urlPath === "/bms-movie-doomsday") {
      res.end(`<!doctype html>
<html>
<head><title>Avengers: Doomsday - Details</title></head>
<body>
  <h1>Avengers: Doomsday</h1>
  <button id="book-btn" onclick="document.getElementById('fmt-dialog').hidden=false">Book tickets</button>
  <div id="fmt-dialog" role="dialog" aria-modal="true" hidden>
    <h3>Select language and format</h3>
    <button onclick="location.href='/bms-showtimes'">2D</button>
  </div>
</body>
</html>`);
      return;
    }

    if (urlPath === "/bms-showtimes") {
      res.end(`<!doctype html>
<html>
<head><title>Avengers: Doomsday Showtimes</title></head>
<body>
  <h1>Avengers: Doomsday Showtimes</h1>
  <button id="d18" aria-selected="false" onclick="this.setAttribute('aria-selected','true');document.getElementById('shows').hidden=false;">FRI 18 DEC</button>
  <div id="shows" hidden>INOX Mall of Asia 07:45 AM LASER</div>
</body>
</html>`);
      return;
    }

    res.statusCode = 404;
    res.end("Not Found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test(
  "Phase 1 live local HTTP fixtures verify multi-child cards, overlays, Shadow DOM, hover pointers, below-fold cards, duplicates, non-interactive exclusions, stale refs, and BookMyShow regression",
  { skip: !hasInstalledChromium() },
  async () => {
    const srv = await startFixtureServer();
    const tmpProfile = fs.mkdtempSync(
      path.join(os.tmpdir(), "vex-phase1-profile-"),
    );
    const cdp = new BrowserCDPBackend({ profileDir: tmpProfile });

    try {
      await cdp.ensureStarted({ headless: true });

      // 1. Navigate to multi-feature fixture with 110 nav links above main content
      await cdp.navigate(`${srv.baseUrl}/`);
      const snap = await cdp.observePage();

      // Non-interactive container must NOT be promoted
      assert.equal(
        snap.elements.some((e) => e.name.includes("Release Notes 2026")),
        false,
        "Non-interactive div should not be marked clickable",
      );

      // Multi-child card (>3 children) with center covered by sibling badge is still discovered & clickable
      const cardMatches = cdp.findElements({ query: "Starlight Odyssey" });
      assert.ok(cardMatches.length >= 1, "Multi-child card must be found");
      const starCard = cardMatches[0];
      assert.equal(starCard.isCard, true);
      assert.equal(starCard.partiallyCovered, true);
      assert.ok(starCard.hitPoint, "Un-occluded quadrant hitPoint required");

      // Nested inner button inside card preserves parentCardName context and ranks cleanly above enclosing card
      const trailerHits = cdp.findElements({ query: "Watch Trailer" });
      assert.ok(trailerHits.length >= 1);
      assert.equal(trailerHits[0].name, "Watch Trailer");
      assert.equal(trailerHits[0].ambiguous, false);
      assert.equal(trailerHits[0].parentCardName, "Starlight Odyssey");

      // Hover-only CSS cursor:pointer container discovered
      const hoverHits = cdp.findElements({ query: "Hover Lamp Special" });
      assert.equal(hoverHits.length, 1);

      // Shadow DOM button discovered & clickable
      const shadowHits = cdp.findElements({ query: "Save From Shadow" });
      assert.equal(shadowHits.length, 1);
      assert.equal(shadowHits[0].inShadowRoot, true);
      const shadowClick = await cdp.clickElement({ ref: shadowHits[0].ref });
      assert.ok(shadowClick.snapshot.visibleText.includes("SHADOW_SAVED"));

      // Nested button click inside overlay-covered card works cleanly
      const refreshedTrailer = cdp.findElements({
        query: "Watch Trailer",
        snapshot: shadowClick.snapshot,
      })[0];
      const trailerClick = await cdp.clickElement({
        ref: refreshedTrailer.ref,
      });
      assert.ok(trailerClick.snapshot.visibleText.includes("TRAILER_OPENED"));

      // Below-the-fold card discovered despite 110 top <nav> links
      const belowHits = cdp.findElements({
        query: "Below Fold Horizon",
        snapshot: trailerClick.snapshot,
      });
      assert.equal(
        belowHits.length,
        1,
        "Below-the-fold card must not be starved by nav links",
      );
      assert.equal(belowHits[0].inViewport, false);

      // Ambiguous duplicate titles detected and rejected without ref
      const dupHits = cdp.findElements({
        query: "Studio Headphones",
        snapshot: trailerClick.snapshot,
      });
      assert.equal(dupHits.length, 2);
      assert.equal(dupHits[0].ambiguous, true);
      await assert.rejects(
        cdp.clickElement({ query: "Studio Headphones" }),
        /Ambiguous target/,
      );
      assert.throws(
        () =>
          cdp.findElements({
            query: "Studio Headphones",
            requireUnique: true,
            snapshot: trailerClick.snapshot,
          }),
        /Ambiguous target/,
      );

      // Explicit ref click on stale mutated element rejects safely instead of clicking dead coordinates
      const removable = cdp.findElements({
        query: "Volatile Action",
        snapshot: trailerClick.snapshot,
      })[0];
      await cdp.send("Runtime.evaluate", {
        expression: "document.getElementById('removable-btn')?.remove()",
      });
      await assert.rejects(
        cdp.clickElement({ ref: removable.ref }),
        /became stale/,
      );

      // Clicking multi-child center-occluded card via ref clicks exposed quadrant & navigates!
      await cdp.navigate(`${srv.baseUrl}/`);
      const snapReset = await cdp.observePage();
      const cardRef = cdp.findElements({
        query: "Starlight Odyssey",
        snapshot: snapReset,
      })[0].ref;
      const cardClick = await cdp.clickElement({ ref: cardRef });
      assert.ok(
        cardClick.snapshot.url.endsWith("/movie/starlight-odyssey"),
        `Expected navigation to /movie/starlight-odyssey, got ${cardClick.snapshot.url}`,
      );

      // Navigating away renders old card ref stale both by snapshotId guard and absent ref lookup
      await assert.rejects(
        cdp.clickElement({ ref: cardRef, snapshotId: snapReset.snapshotId }),
        /became stale/,
      );
      await assert.rejects(
        cdp.clickElement({ ref: cardRef }),
        /Element not found on page/,
      );

      // Below-the-fold card click automatically scrolls into view and navigates
      await cdp.navigate(`${srv.baseUrl}/`);
      const snapForScroll = await cdp.observePage();
      const belowCard = cdp.findElements({
        query: "Below Fold Horizon",
        snapshot: snapForScroll,
      })[0];
      const belowClick = await cdp.clickElement({ ref: belowCard.ref });
      assert.ok(belowClick.snapshot.url.endsWith("/movie/below-fold-hit"));

      // Hover-only cursor:pointer container click navigates cleanly
      await cdp.navigate(`${srv.baseUrl}/`);
      const snapForHover = await cdp.observePage();
      const hoverCard = cdp.findElements({
        query: "Hover Lamp Special",
        snapshot: snapForHover,
      })[0];
      const hoverClick = await cdp.clickElement({ ref: hoverCard.ref });
      assert.ok(hoverClick.snapshot.url.endsWith("/product/hover-desk-lamp"));

      // Deterministic BookMyShow pattern regression:
      // Region modal -> below-fold multi-child movie card with scrim -> Book tickets -> 2D -> FRI 18 DEC -> showtimes
      await cdp.navigate(`${srv.baseUrl}/bms-home`);
      const bms1 = await cdp.observePage();
      // Modal obscures underlying page until dismissed
      const cityBtn = cdp.findElements({
        query: "Bengaluru",
        snapshot: bms1,
      })[0];
      assert.equal(cityBtn.insideModal, true);
      const afterCity = await cdp.clickElement({ ref: cityBtn.ref });

      const doomsdayCard = cdp.findElements({
        query: "Avengers: Doomsday",
        snapshot: afterCity.snapshot,
      })[0];
      assert.ok(doomsdayCard, "Avengers: Doomsday card discovered below fold");
      const moviePage = await cdp.clickElement({ ref: doomsdayCard.ref });
      assert.ok(moviePage.snapshot.url.endsWith("/bms-movie-doomsday"));

      const bookBtn = cdp.findElements({
        query: "Book tickets",
        snapshot: moviePage.snapshot,
      })[0];
      const fmtModal = await cdp.clickElement({ ref: bookBtn.ref });

      const fmt2d = cdp.findElements({
        query: "2D",
        snapshot: fmtModal.snapshot,
      })[0];
      const showPage = await cdp.clickElement({ ref: fmt2d.ref });
      assert.ok(showPage.snapshot.url.endsWith("/bms-showtimes"));

      const dec18 = cdp.findElements({
        query: "FRI 18 DEC",
        snapshot: showPage.snapshot,
      })[0];
      const finalShow = await cdp.clickElement({ ref: dec18.ref });
      assert.ok(
        finalShow.snapshot.visibleText.includes(
          "INOX Mall of Asia 07:45 AM LASER",
        ),
      );
    } finally {
      await cdp.close();
      await srv.close();
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    }
  },
);

test("BrowserCDPBackend findElements ranks main/modal elements above nav/footer duplicates and flags exact ties", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-unit-perc-"));
  const cdp = new BrowserCDPBackend({ profileDir: tmpDir });
  try {
    const snap = {
      snapshotId: 7,
      elements: [
        {
          ref: "e1",
          name: "Avengers: Doomsday",
          text: "Avengers: Doomsday",
          role: "link",
          visible: true,
          disabled: false,
          inNavOrFooter: true,
          isCard: false,
          insideModal: false,
        },
        {
          ref: "e2",
          name: "Avengers: Doomsday",
          text: "Avengers: Doomsday Action",
          role: "button",
          visible: true,
          disabled: false,
          inNavOrFooter: false,
          isCard: true,
          insideModal: false,
        },
        {
          ref: "e3",
          name: "Twin Product",
          text: "Twin Product",
          role: "button",
          visible: true,
          disabled: false,
          inNavOrFooter: false,
          isCard: true,
          insideModal: false,
        },
        {
          ref: "e4",
          name: "Twin Product",
          text: "Twin Product",
          role: "button",
          visible: true,
          disabled: false,
          inNavOrFooter: false,
          isCard: true,
          insideModal: false,
        },
      ],
    };

    const movieHits = cdp.findElements({
      query: "Avengers: Doomsday",
      snapshot: snap,
    });
    assert.equal(movieHits[0].ref, "e2");
    assert.equal(movieHits[0].ambiguous, false);

    assert.throws(
      () =>
        cdp.findElements({
          query: "Twin Product",
          requireUnique: true,
          snapshot: snap,
        }),
      /Ambiguous target/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test(
  "Stage 2 verifies destination, text, single submit and native select readback",
  { skip: !hasInstalledChromium() },
  async (t) => {
    const { AgentController } = require("../app/agent/agent");
    const { AgentPlanner } = require("../app/agent/planner");
    const { AgentExecutor } = require("../app/agent/executor");
    const server = http.createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "/wrong" });
        res.end();
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end(`<title>Stock search fixture</title><h1>Find local inventory</h1>
   <form id="lookup"><input placeholder="Search" id="q"><button>Find</button></form>
   <div id="result"></div><label for="color">Color</label>
   <select id="color"><option value="r">Red</option><option value="b">Blue</option><option disabled>Grey</option></select>
   <script>
   window.attempts=0;window.changes=0;
   color.onchange=()=>{changes++;if(location.pathname==='/revert')setTimeout(()=>color.value='r',50)}
   lookup.onsubmit=e=>{e.preventDefault();attempts++;if(location.pathname==='/ignored')return;
   result.innerText='Stock '+q.value+' 23';history.pushState({},'', '/results')}
   </script>`);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "vex-stage2-"));
    const c = new BrowserCDPBackend({ profileDir });
    const read = async (expression) => {
      const result = await c.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
      });
      assert.equal(result.exceptionDetails, undefined);
      return result.result.value;
    };
    const planner = new AgentPlanner({ now: () => new Date(2026, 11, 1) });
    const executor = new AgentExecutor({ browserCdp: c });
    try {
      await c.ensureStarted({ headless: true });
      for (let i = 0; i < Number(process.env.VEX_STAGE2_ROUNDS || 1); i++) {
        // Each round is an independent session. The ignored submission leaves
        // an unresolved attempt in that round's controller.
        const controller = new AgentController({ planner, executor });
        const page = async (route) =>
          (
            await c.navigate(base + route, {
              waitForText: "Find local inventory",
              timeoutMs: 3500,
            })
          ).snapshot;
        const start = await page("/form");
        await read("document.body.style.marginLeft='" + ((i % 15) + 5) + "px'");
        const search = start.elements.find((e) => e.name === "Search");
        const entry = await c.enterText({
          ref: search.ref,
          snapshotId: start.snapshotId,
          text: "Paper",
          submit: true,
        });
        assert.equal(entry.valueVerified, true);
        assert.deepEqual(
          await read("[q.value,location.pathname,result.innerText,attempts]"),
          ["Paper", "/results", "Stock Paper 23", 1],
        );
        const task = await controller.runTask(
          "Open " + base + "/form and select Blue from Color",
        );
        assert.equal(task.status, "COMPLETED", task.summary);
        assert.deepEqual(
          await read("[color.value,color.selectedOptions[0].label,changes]"),
          ["b", "Blue", 1],
        );
        const choose = async (snapshot, option) =>
          c.selectOption({
            ref: snapshot.elements.find((e) => e.tag === "select").ref,
            snapshotId: snapshot.snapshotId,
            option,
          });
        await assert.rejects(choose(await c.observePage(), "Grey"), /disabled/);
        await read("color.add(new Option('Blue','other'))");
        await assert.rejects(
          choose(await c.observePage(), "Blue"),
          /ambiguous/,
        );
        const stale = await page("/form");
        await read("color.options[1].value='other'");
        await assert.rejects(choose(stale, "Blue"), /stale/);
        assert.equal(await read("changes"), 0);
        await assert.rejects(
          choose(await page("/revert"), "Blue"),
          /not retained/,
        );
        assert.deepEqual(await read("[color.value,changes]"), ["r", 1]);
        const field = await page("/edit");
        await read("q.oninput=()=>setTimeout(()=>q.value='rejected',40)");
        await assert.rejects(
          c.enterText({
            ref: field.elements.find((e) => e.name === "Search").ref,
            text: "Paper",
            submit: true,
          }),
          /not retained/,
        );
        assert.equal(await read("attempts"), 0);
        await page("/danger");
        await read("lookup.querySelector('button').innerText='Pay Now'");
        const unsafe = await c.observePage();
        await assert.rejects(
          c.enterText({
            ref: unsafe.elements.find((e) => e.name === "Search").ref,
            text: "Paper",
            submit: true,
          }),
          /submission target/,
        );
        assert.deepEqual(await read("[attempts,q.value]"), [0, ""]);
        await page("/ignored");
        const ignored = await controller.runTask(
          "Open " + base + "/ignored and search for Paper",
        );
        assert.equal(ignored.status, "BLOCKED", ignored.summary);
        assert.deepEqual(await read("[q.value,attempts]"), ["Paper", 1]);
        await assert.rejects(
          c.navigate(base + "/redirect", { timeoutMs: 1500 }),
          /destination/,
        );
        await assert.rejects(
          c.navigate(base + "/missing", {
            waitForText: "absent marker",
            timeoutMs: 400,
          }),
          /not verified/,
        );
      }
    } finally {
      await c.close();
      server.close();
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  },
);
