import { $ } from "zx";

function getTimestamp() {
  const date = new Date();
  date.setTime(date.getTime() + (9 * 60 * 60 * 1000));
  const timestamp = date.toISOString().replace("T", " ").slice(0, 16);
  return timestamp;
}

function getRepos(repoList) {
  const text = Deno.readTextFileSync(repoList);
  return text.split("\n")
    .filter((line) => line != "" && !line.startsWith(";"))
    .map((line) => {
      let [url, repoName] = line.split(" ");
      if (!repoName) {
        if (url.endsWith("/")) url = url.slice(0, -1);
        if (url.endsWith(".git")) url = url.slice(0, -4);
        repoName = url.split("/").at(-1);
      }
      return repoName;
    });
}

async function build(repoList) {
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    $.cwd = `${basedir}/../${repoName}`;
    console.log(`%c${repoName}`, "font-weight: bold");
    try {
      await $`bash build.sh`.quiet();
    } catch (err) {
      console.log(err);
    }
  }
  $.cwd = basedir;
}

async function grep(repoList, keyword, args) {
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    $.cwd = `${basedir}/../${repoName}`;
    console.log(`%c${repoName}`, "font-weight: bold");
    try {
      const result = await $`rg --count ${keyword} ${args.join(" ")}`.quiet();
      console.log(result.stdout);
    } catch (_err) {
      /* skip error */
    }
  }
  $.cwd = basedir;
}

async function updateServiceWorker(repoList) {
  const timestamp = getTimestamp();
  const from = "^const CACHE_NAME.*$";
  const to = `const CACHE_NAME = "${timestamp}";`;
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    $.cwd = `${basedir}/../${repoName}`;
    await $`fdfind --glob -p **/src/**/sw.js -x sd -f m ${from} ${to} {}`
      .quiet();
  }
  $.cwd = basedir;
}

async function updateBootstrap(repoList) {
  const from = "bootstrap@5.3.7";
  const to = "bootstrap@5.3.8";
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    $.cwd = `${basedir}/../${repoName}`;
    await $`fdfind -tf -p -e html src -x sd -s ${from} ${to} {}`.quiet();
    await $`fdfind -tf -p -e js src -x sd -s ${from} ${to} {}`.quiet();
    await $`fdfind -tf -p -e eta eta -x sd -s ${from} ${to} {}`.quiet();
    await $`fdfind -tf -p layouts -x sd -s ${from} ${to} {}`.quiet();
    await $`fdfind page.eta -x sd -s ${from} ${to} {}`.quiet();
  }
  $.cwd = basedir;
}

async function updateSignaturePad(repoList) {
  const from = "signature_pad@5.1.8";
  const to = "signature_pad@5.1.9";
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    $.cwd = `${basedir}/../${repoName}`;
    await $`fdfind -tf -p -e js src -x sd -s ${from} ${to}`.quiet();
  }
  $.cwd = basedir;
}

async function updateTfjs(repoList) {
  const from = "@tensorflow/tfjs@4.21.0";
  const to = "@tensorflow/tfjs@4.22.0";
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    $.cwd = `${basedir}/../${repoName}`;
    await $`fdfind -tf -p -e js src -x sd -s ${from} ${to}`.quiet();
  }
  $.cwd = basedir;
}

/** Load footer templates for a category (e.g. "music").
 *  Expects footer/<category>/{en,ja,default}.html with optional {{REPO}} placeholder.
 */
function loadFooterTemplates(category) {
  const dir = `footer/${category}`;
  const langs = ["en", "ja", "default"];
  const templates = {};
  for (const lang of langs) {
    const path = `${dir}/${lang}.html`;
    try {
      templates[lang] = Deno.readTextFileSync(path).trimEnd() + "\n";
    } catch {
      /* optional lang file */
    }
  }
  if (!templates.default && templates.en) {
    templates.default = templates.en;
  }
  if (!templates.default) {
    throw new Error(
      `No footer template found under ${dir}/ (need at least default.html or en.html)`,
    );
  }
  return templates;
}

/** Detect language from HTML path relative to repo root. */
function detectLang(relativePath) {
  // e.g. src/ja/index.html, src/en/foo.html, docs/ja/index.html
  const m = relativePath.match(/(?:^|\/)(ja|en)(?:\/|$)/);
  return m ? m[1] : "default";
}

/** Replace the first <footer>...</footer> block in HTML text. */
function replaceFooter(html, newFooter) {
  const re = /<footer\b[^>]*>[\s\S]*?<\/footer>/i;
  if (!re.test(html)) return null;
  return html.replace(re, newFooter.trimEnd());
}

/**
 * Replace <footer> in every HTML under src/ (and docs/ if present) for each repo.
 * Usage: deno run -A update.js footer music list/music.lst
 *        deno run -A update.js footer music list/music.lst --commit
 */
async function updateFooter(category, repoList, options = {}) {
  const templates = loadFooterTemplates(category);
  const basedir = Deno.cwd();
  const repos = getRepos(repoList);

  for (const repoName of repos) {
    const repoDir = `${basedir}/../${repoName}`;
    console.log(`%c${repoName}`, "font-weight: bold");
    let changed = 0;
    let skipped = 0;

    const files = [];
    async function walkHtml(dir) {
      try {
        for await (const entry of Deno.readDir(dir)) {
          const p = `${dir}/${entry.name}`;
          if (entry.isDirectory) {
            if (entry.name === "node_modules" || entry.name === ".git") {
              continue;
            }
            await walkHtml(p);
          } else if (entry.isFile && entry.name.endsWith(".html")) {
            files.push(p);
          }
        }
      } catch {
        /* dir missing */
      }
    }
    await walkHtml(`${repoDir}/src`);
    await walkHtml(`${repoDir}/docs`);

    if (files.length === 0) {
      console.log("  (skip: no html under src/ or docs/)");
      continue;
    }

    for (const filePath of files) {
      // Skip non-page html if needed (keep all for safety)
      let html;
      try {
        html = Deno.readTextFileSync(filePath);
      } catch {
        continue;
      }
      if (!/<footer\b/i.test(html)) {
        skipped++;
        continue;
      }

      const rel = filePath.slice(repoDir.length + 1);
      const lang = detectLang(rel);
      const raw = templates[lang] || templates.default;
      const footer = raw.replaceAll("{{REPO}}", repoName);

      const next = replaceFooter(html, footer);
      if (next == null) {
        skipped++;
        continue;
      }
      if (next === html) {
        console.log(`  = ${rel}`);
        continue;
      }
      Deno.writeTextFileSync(filePath, next);
      changed++;
      console.log(`  ✓ ${rel} [${lang}]`);
    }

    if (changed === 0 && skipped === 0 && files.length === 0) {
      console.log("  (no html under src/ or docs/)");
    } else if (changed === 0) {
      console.log(`  (no change; ${skipped} without footer)`);
    }
  }

  $.cwd = basedir;

  if (options.commit) {
    const comment = `update ${category} footer`;
    await $`gitn add .. ${repoList} -A`.quiet();
    await $`gitn commit .. ${repoList} -m ${comment}`.quiet();
    await $`gitn push .. ${repoList}`.quiet();
  }
}

switch (Deno.args[0]) {
  case "build":
    await build(Deno.args[1]);
    break;
  case "grep":
    await grep(Deno.args[1], Deno.args[2], Deno.args.slice(3));
    break;
  case "sw.js":
    await updateServiceWorker(Deno.args[1]);
    break;
  case "tfjs": {
    await updateTfjs("list/tfjs.lst");
    await updateServiceWorker("list/tfjs.lst");
    await build("list/tfjs.lst");
    const comment = "bump tfjs from 4.21.0 to 4.22.0";
    await $`gitn add .. list/tfjs.lst -A`.quiet();
    await $`gitn commit .. list/tfjs.lst -m ${comment}`.quiet();
    await $`gitn push .. list/tfjs.lst`.quiet();
    break;
  }
  case "bootstrap": {
    await updateBootstrap("list/all.lst");
    await updateServiceWorker("list/all.lst");
    await build("list/all.lst");
    const comment = "bump bootstrap from 5.3.7 to 5.3.8";
    await $`gitn add .. list/all.lst -A`.quiet();
    await $`gitn commit .. list/all.lst -m ${comment}`.quiet();
    await $`gitn push .. list/all.lst`.quiet();
    break;
  }
  case "signature_pad": {
    await updateSignaturePad("list/signature_pad.lst");
    await updateServiceWorker("list/signature_pad.lst");
    await build("list/signature_pad.lst");
    const comment = "bump signature_pad from 5.1.8 to 5.1.9";
    await $`gitn add .. list/signature_pad.lst -A`.quiet();
    await $`gitn commit .. list/signature_pad.lst -m ${comment}`.quiet();
    await $`gitn push .. list/signature_pad.lst`.quiet();
    break;
  }
  case "footer": {
    // deno run -A update.js footer music list/music.lst
    // deno run -A update.js footer music list/music.lst --commit
    const category = Deno.args[1];
    const repoList = Deno.args[2] || `list/${category}.lst`;
    const commit = Deno.args.includes("--commit");
    if (!category) {
      console.log("Usage: update.js footer <category> [repoList] [--commit]");
      console.log("  category: directory under footer/ (e.g. music)");
      console.log("  templates: footer/<category>/{en,ja,default}.html");
      console.log("  placeholder: {{REPO}} → repository name in Contact link");
      Deno.exit(1);
    }
    await updateFooter(category, repoList, { commit });
    break;
  }
  case "help":
  case "--help":
  default:
    console.log("Usage: update.js [command] [repoList]");
    console.log("Examples:");
    console.log("  update.js bootstrap");
    console.log("  update.js build list/tfjs.lst");
    console.log("  update.js grep all.lst title src/index.html");
    console.log("  update.js footer music list/music.lst");
    console.log("  update.js footer music list/music.lst --commit");
}
