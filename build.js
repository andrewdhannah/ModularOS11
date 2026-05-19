// build.js — Modular OS 11 Desktop bundler
//
// Produces two outputs from the modular source files:
//
//   1. os.bundle.js  — dev bundle loaded by index.html during development
//
//   2. dist.html     — single self-contained file, fully offline
//                      Safe for file://, OneNote embeds, USB, SharePoint, email.
//                      No external requests — everything is inlined.
//
// Run with:  node build.js

const fs   = require("fs");
const path = require("path");

// ─── Paths ────────────────────────────────────────────────────────────────────
const ROOT           = __dirname;
const APPS_DIR       = path.join(ROOT, "apps");
const SCENARIOS_DIR  = path.join(ROOT, "scenarios");
const CORE_PATH      = path.join(ROOT, "src", "os-core.js");
const EVENT_BUS_PATH = path.join(ROOT, "src", "event-bus.js");
const COMPOSITOR_PATH= path.join(ROOT, "src", "compositor.js");
const WORKSPACES_PATH= path.join(ROOT, "src", "workspaces.js");
const CSS_PATH       = path.join(ROOT, "os.css");
const INDEX_PATH     = path.join(ROOT, "index.html");
const SCORING_PATH   = path.join(ROOT, "src", "scoring.js");
const HEALTH_PATH    = path.join(ROOT, "src", "health-checks.js");
const SHORTCUTS_PATH = path.join(ROOT, "src", "keyboard-shortcuts.js");
const BUNDLE_OUT     = path.join(ROOT, "os.bundle.js");
const DIST_OUT       = path.join(ROOT, "dist.html");

// ─── Read + embed app HTML files ─────────────────────────────────────────────
// Each .html file in /apps is read and stored in APP_HTML keyed by its
// filename (lowercase, no extension) so it matches the app IDs in os-core.js.
//
// BUG FIX: previously "Ado.html" produced key "Ado" but the engine
//          looks for "ado" — .toLowerCase() ensures they always match.
function readApps() {
  const files = fs.readdirSync(APPS_DIR).filter((f) => f.endsWith(".html"));
  const appHtml = {};

  // Pre-read sprite images for inlining into QTube
  const VIDEOS_DIR = path.join(ROOT, "videos");
  const spriteCache = {};
  if (fs.existsSync(VIDEOS_DIR)) {
    const spriteFiles = fs.readdirSync(VIDEOS_DIR).filter((f) => f.endsWith(".png"));
    for (const sf of spriteFiles) {
      const fullPath = path.join(VIDEOS_DIR, sf);
      const data = fs.readFileSync(fullPath);
      spriteCache[sf] = "data:image/png;base64," + data.toString("base64");
    }
  }

  for (const file of files) {
    // Normalise key to lowercase so it matches APPS{} in os-core.js
    const id   = path.basename(file, ".html").toLowerCase();
    const full = path.join(APPS_DIR, file);
    let   html = fs.readFileSync(full, "utf8");

    // Inline sprite images as base64 data URIs for srcdoc iframe compatibility
    if (spriteCache) {
      html = html.replace(/url\(['"]?videos\/([^'")]+)['"]?\)/gi, function (match, filename) {
        if (spriteCache[filename]) {
          return "url('" + spriteCache[filename] + "')";
        }
        return match;
      });
    }

    // Step 1 — pull out <script> blocks so we never escape their internals
    const scripts = [];
    html = html.replace(/<script[\s\S]*?<\/script>/gi, (block) => {
      scripts.push(block);
      return `__SCRIPT_BLOCK_${scripts.length - 1}__`;
    });

    // Step 2 — escape special template-literal chars in the non-script HTML
    html = html
      .replace(/\\/g,   "\\\\")  // backslash first (order matters)
      .replace(/`/g,    "\\`")   // backtick
      .replace(/\$\{/g, "\\${"); // template placeholder

    // Step 3 — restore the untouched script blocks
    html = html.replace(/__SCRIPT_BLOCK_(\d+)__/g, (_, i) => scripts[i]);

    appHtml[id] = html;
  }

  return appHtml;
}

// ─── Read + combine scenario JS files ────────────────────────────────────────
// Each scenario file already contains its own  window.SCENARIOS = ... || {}
// guard, so we do NOT add a duplicate header here.
function readScenarios() {
  if (!fs.existsSync(SCENARIOS_DIR)) return "";

  const files = fs.readdirSync(SCENARIOS_DIR).filter((f) => f.endsWith(".js"));

  // CRITICAL: initialise the registry BEFORE any scenario file tries to write
  // to it.  Without this, `window.SCENARIOS["case-001"] = ...` throws
  // `TypeError: Cannot set properties of undefined` and the entire script
  // crashes — locking the UI (frozen clock, unclickable lock screen, etc.).
  let combined = "// Scenario registry — must exist before individual scenario files run.\n";
  combined    += "window.SCENARIOS = window.SCENARIOS || {};\n\n";

  for (const file of files) {
    const full = path.join(SCENARIOS_DIR, file);
    combined += fs.readFileSync(full, "utf8") + "\n";
  }

  return combined;
}

// ─── Architecture layers (read if they exist) ──────────────────────────────────
function readArchLayer(filePath, label) {
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, "utf8") + "\n";
  }
  console.warn("⚠  " + label + " not found at:", filePath);
  return "// " + label + " not found — skipped\n";
}

// ─── Build ────────────────────────────────────────────────────────────────────
function build() {
  const core        = fs.readFileSync(CORE_PATH,  "utf8");
  const css         = fs.readFileSync(CSS_PATH,   "utf8");
  const indexHtml   = fs.readFileSync(INDEX_PATH, "utf8");
  const apps        = readApps();
  const scenariosJs = readScenarios();

// Bug 1: Read scoring.js
const scoringJs = fs.existsSync(SCORING_PATH)
                    ? fs.readFileSync(SCORING_PATH, "utf8") + "\n"
                    : "// scoring.js not found — scoring disabled\n";

// Read health-checks.js
const healthJs = fs.existsSync(HEALTH_PATH)
                    ? fs.readFileSync(HEALTH_PATH, "utf8") + "\n"
                    : "// health-checks.js not found\n";

// Read keyboard-shortcuts.js
const shortcutsJs = fs.existsSync(SHORTCUTS_PATH)
                    ? fs.readFileSync(SHORTCUTS_PATH, "utf8") + "\n"
                    : "// keyboard-shortcuts.js not found\n";

// Architecture layers — loaded in dependency order
const eventBusJs    = readArchLayer(EVENT_BUS_PATH,  "event-bus.js");
  const compositorJs  = readArchLayer(COMPOSITOR_PATH, "compositor.js");
  const workspacesJs  = readArchLayer(WORKSPACES_PATH, "workspaces.js");

  // APP_HTML is declared as a plain const so os-core.js can reference it
  const appHtmlDecl = "const APP_HTML = " + JSON.stringify(apps, null, 2) + ";\n";

  // Wrap os-core.js in an IIFE so its variables don't pollute the global scope
  const wrappedCore = "(function(){\n" + core + "\n})();\n";

   // ── Output 1: os.bundle.js (for local dev with index.html) ────────────────
    const bundleContent =
      "// os.bundle.js — generated by build.js — do not edit by hand\n\n" +
      eventBusJs  + "\n" +   // Event Bus — decoupled pub/sub
      compositorJs+ "\n" +   // Compositor — window layout engine
      workspacesJs+ "\n" +   // Workspaces — IndexedDB session persistence
      appHtmlDecl + "\n" +
      scenariosJs + "\n" +
      wrappedCore + "\n" +
      scoringJs   + "\n" +
      shortcutsJs + "\n" +
      healthJs;

  fs.writeFileSync(BUNDLE_OUT, bundleContent, "utf8");
  console.log("✓ Built:", BUNDLE_OUT);

   // ── Output 2: dist.html (single self-contained file) ─────────────────────
   // This file has zero external dependencies — safe to open via file://
   // or embed in OneNote because the browser never needs to make a network
   // (or local-filesystem) request for a secondary resource.
   const inlineStyle  = "<style>\n"  + css + "\n</style>";

   // IMPORTANT: when JS is inlined inside an HTML <script> tag, the browser's
   // HTML parser scans the raw text for </script> to find the end of the block.
   // Any </script> inside our JSON strings (from the app HTML files) would
   // terminate the script prematurely → black screen.
   // Fix: replace every </script with <\/script — the HTML parser won't match
   // it but the JS engine treats the forward-slash as harmless.
    const safeJs = (eventBusJs + "\n" + compositorJs + "\n" + workspacesJs + "\n" + appHtmlDecl + "\n" + scenariosJs + "\n" + wrappedCore + "\n" + scoringJs + "\n" + shortcutsJs + "\n" + healthJs)
     .replace(/<\/script/gi, "<\\/script");

  const inlineScript = "<script>\n" + safeJs + "\n</script>";

  // Replace <link rel="stylesheet" href="os.css" …> with the inlined CSS
  let distHtml = indexHtml.replace(
    /<link[^>]+href=["']os\.css["'][^>]*\/?>/i,
    inlineStyle
  );

  // Replace <script src="os.bundle.js"></script> with the inlined JS
  distHtml = distHtml.replace(
    /<script[^>]+src=["']os\.bundle\.js["'][^>]*><\/script>/i,
    inlineScript
  );

  fs.writeFileSync(DIST_OUT, distHtml, "utf8");
  console.log("✓ Built:", DIST_OUT);

  console.log("\n✓ Modular OS 11 build complete.");
  console.log("  → dist.html   : share this file (fully self-contained)");
  console.log("  → os.bundle.js: use with index.html for local development");
}

build();
