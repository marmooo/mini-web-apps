const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".deno",
  "vendor",
]);

function getTimestamp() {
  const date = new Date();
  date.setTime(date.getTime() + 9 * 60 * 60 * 1000);
  return date.toISOString().replace("T", " ").slice(0, 16);
}

function getRepos(repoList) {
  const text = Deno.readTextFileSync(repoList);
  return text
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith(";"))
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

/** Recursively collect file paths under dir matching predicate. */
async function walkFiles(dir, predicate) {
  const out = [];
  async function walk(d) {
    let entries;
    try {
      entries = [];
      for await (const e of Deno.readDir(d)) entries.push(e);
    } catch {
      return;
    }
    for (const entry of entries) {
      const p = `${d}/${entry.name}`;
      if (entry.isDirectory) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(p);
      } else if (entry.isFile && predicate(entry.name, p)) {
        out.push(p);
      }
    }
  }
  await walk(dir);
  return out;
}

function hasExt(name, exts) {
  const lower = name.toLowerCase();
  return exts.some((ext) => lower.endsWith(ext));
}

/** Replace all occurrences of `from` with `to` in text files under roots. */
async function replaceInFiles(
  roots,
  from,
  to,
  { exts, nameExact, regex } = {},
) {
  let total = 0;
  for (const root of roots) {
    const files = await walkFiles(root, (name) => {
      if (nameExact) return name === nameExact;
      if (exts) return hasExt(name, exts);
      return true;
    });
    for (const file of files) {
      let text;
      try {
        text = Deno.readTextFileSync(file);
      } catch {
        continue;
      }
      let next;
      if (regex) {
        const re = typeof from === "string" ? new RegExp(from, "gm") : from;
        if (!re.test(text)) continue;
        // reset lastIndex after test
        re.lastIndex = 0;
        next = text.replace(re, to);
      } else {
        if (!text.includes(from)) continue;
        next = text.split(from).join(to);
      }
      if (next === text) continue;
      Deno.writeTextFileSync(file, next);
      total++;
    }
  }
  return total;
}

/** Count keyword matches in files (paths or globs relative to cwd). */
async function countInFiles(cwd, keyword, pathArgs) {
  const roots = pathArgs.length > 0
    ? pathArgs.map((a) => (a.startsWith("/") ? a : `${cwd}/${a}`))
    : [cwd];
  let count = 0;
  const filesHit = [];
  for (const root of roots) {
    const st = await Deno.stat(root).catch(() => null);
    if (!st) continue;
    const files = st.isFile ? [root] : await walkFiles(root, () => true);
    for (const file of files) {
      let text;
      try {
        text = Deno.readTextFileSync(file);
      } catch {
        continue;
      }
      // simple substring count (rg --count style: lines with match)
      const lines = text.split("\n");
      let n = 0;
      for (const line of lines) {
        if (line.includes(keyword)) n++;
      }
      if (n > 0) {
        count += n;
        filesHit.push([file.slice(cwd.length + 1) || file, n]);
      }
    }
  }
  return { count, filesHit };
}

async function runCmd(cmd, cwd) {
  const p = new Deno.Command(cmd[0], {
    args: cmd.slice(1),
    cwd,
    stdout: "piped",
    stderr: "piped",
  });
  const { code, stdout, stderr } = await p.output();
  return {
    code,
    stdout: new TextDecoder().decode(stdout),
    stderr: new TextDecoder().decode(stderr),
  };
}

async function build(repoList) {
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    const cwd = `${basedir}/../${repoName}`;
    console.log(`%c${repoName}`, "font-weight: bold");
    const r = await runCmd(["bash", "build.sh"], cwd);
    if (r.code !== 0) {
      console.log(r.stderr || r.stdout || `exit ${r.code}`);
    }
  }
}

async function grep(repoList, keyword, pathArgs) {
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    const cwd = `${basedir}/../${repoName}`;
    console.log(`%c${repoName}`, "font-weight: bold");
    const { filesHit } = await countInFiles(cwd, keyword, pathArgs);
    for (const [path, n] of filesHit) {
      console.log(`${path}:${n}`);
    }
  }
}

async function updateServiceWorker(repoList) {
  const timestamp = getTimestamp();
  const to = `const CACHE_NAME = "${timestamp}";`;
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    const repoDir = `${basedir}/../${repoName}`;
    const n = await replaceInFiles(
      [`${repoDir}/src`],
      "^const CACHE_NAME.*$",
      to,
      { nameExact: "sw.js", regex: true },
    );
    if (n > 0) console.log(`${repoName}: sw.js x${n}`);
  }
}

async function updateBootstrap(repoList) {
  const from = "bootstrap@5.3.7";
  const to = "bootstrap@5.3.8";
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    const repoDir = `${basedir}/../${repoName}`;
    let n = 0;
    n += await replaceInFiles([`${repoDir}/src`], from, to, {
      exts: [".html", ".js"],
    });
    n += await replaceInFiles([`${repoDir}/eta`], from, to, {
      exts: [".eta"],
    });
    n += await replaceInFiles([`${repoDir}/layouts`], from, to, {});
    // page.eta anywhere under repo
    n += await replaceInFiles([repoDir], from, to, { nameExact: "page.eta" });
    if (n > 0) console.log(`${repoName}: ${n} file(s)`);
  }
}

async function updateSignaturePad(repoList) {
  const from = "signature_pad@5.1.8";
  const to = "signature_pad@5.1.9";
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    const n = await replaceInFiles(
      [`${basedir}/../${repoName}/src`],
      from,
      to,
      { exts: [".js"] },
    );
    if (n > 0) console.log(`${repoName}: ${n} file(s)`);
  }
}

async function updateTfjs(repoList) {
  const from = "@tensorflow/tfjs@4.21.0";
  const to = "@tensorflow/tfjs@4.22.0";
  const basedir = Deno.cwd();
  for (const repoName of getRepos(repoList)) {
    const n = await replaceInFiles(
      [`${basedir}/../${repoName}/src`],
      from,
      to,
      { exts: [".js"] },
    );
    if (n > 0) console.log(`${repoName}: ${n} file(s)`);
  }
}

function loadFooterTemplates(category) {
  const dir = `footer/${category}`;
  const templates = {};
  for (const lang of ["en", "ja", "default"]) {
    try {
      templates[lang] = Deno.readTextFileSync(`${dir}/${lang}.html`).trimEnd() +
        "\n";
    } catch {
      /* optional */
    }
  }
  if (!templates.default && templates.en) templates.default = templates.en;
  if (!templates.default) {
    throw new Error(
      `No footer template under ${dir}/ (need default.html or en.html)`,
    );
  }
  return templates;
}

function detectLang(relativePath) {
  const m = relativePath.match(/(?:^|\/)(ja|en)(?:\/|$)/);
  return m ? m[1] : "default";
}

function replaceFooter(html, newFooter) {
  const re = /<footer\b[^>]*>[\s\S]*?<\/footer>/i;
  if (!re.test(html)) return null;
  return html.replace(re, newFooter.trimEnd());
}

async function updateFooter(category, repoList, options = {}) {
  const templates = loadFooterTemplates(category);
  const basedir = Deno.cwd();

  for (const repoName of getRepos(repoList)) {
    const repoDir = `${basedir}/../${repoName}`;
    console.log(`%c${repoName}`, "font-weight: bold");

    const files = [
      ...await walkFiles(`${repoDir}/src`, (n) => hasExt(n, [".html"])),
      ...await walkFiles(`${repoDir}/docs`, (n) => hasExt(n, [".html"])),
    ];

    if (files.length === 0) {
      console.log("  (skip: no html under src/ or docs/)");
      continue;
    }

    let changed = 0;
    for (const filePath of files) {
      let html;
      try {
        html = Deno.readTextFileSync(filePath);
      } catch {
        continue;
      }
      if (!/<footer\b/i.test(html)) continue;

      const rel = filePath.slice(repoDir.length + 1);
      const lang = detectLang(rel);
      const footer = (templates[lang] || templates.default).replaceAll(
        "{{REPO}}",
        repoName,
      );
      const next = replaceFooter(html, footer);
      if (next == null || next === html) continue;
      Deno.writeTextFileSync(filePath, next);
      changed++;
      console.log(`  ✓ ${rel} [${lang}]`);
    }
    if (changed === 0) console.log("  (no change)");
  }

  if (options.commit) {
    await gitnCommit(repoList, `update ${category} footer`);
  }
}

async function gitnCommit(repoList, comment) {
  const basedir = Deno.cwd();
  for (
    const cmd of [
      ["gitn", "add", "..", repoList, "-A"],
      ["gitn", "commit", "..", repoList, "-m", comment],
      ["gitn", "push", "..", repoList],
    ]
  ) {
    const r = await runCmd(cmd, basedir);
    if (r.code !== 0) {
      console.error(r.stderr || r.stdout || `gitn failed: ${cmd.join(" ")}`);
    }
  }
}

const args = Deno.args;
switch (args[0]) {
  case "build":
    await build(args[1]);
    break;
  case "grep":
    await grep(args[1], args[2], args.slice(3));
    break;
  case "sw.js":
    await updateServiceWorker(args[1]);
    break;
  case "tfjs": {
    await updateTfjs("list/tfjs.lst");
    await updateServiceWorker("list/tfjs.lst");
    await build("list/tfjs.lst");
    await gitnCommit("list/tfjs.lst", "bump tfjs from 4.21.0 to 4.22.0");
    break;
  }
  case "bootstrap": {
    await updateBootstrap("list/all.lst");
    await updateServiceWorker("list/all.lst");
    await build("list/all.lst");
    await gitnCommit("list/all.lst", "bump bootstrap from 5.3.7 to 5.3.8");
    break;
  }
  case "signature_pad": {
    await updateSignaturePad("list/signature_pad.lst");
    await updateServiceWorker("list/signature_pad.lst");
    await build("list/signature_pad.lst");
    await gitnCommit(
      "list/signature_pad.lst",
      "bump signature_pad from 5.1.8 to 5.1.9",
    );
    break;
  }
  case "footer": {
    const category = args[1];
    const repoList = args[2] || `list/${category}.lst`;
    const commit = args.includes("--commit");
    if (!category) {
      console.log(
        "Usage: update.js footer <category> [repoList] [--commit]",
      );
      console.log("  templates: footer/<category>/{en,ja,default}.html");
      console.log("  {{REPO}} → repository name in Contact link");
      Deno.exit(1);
    }
    await updateFooter(category, repoList, { commit });
    break;
  }
  case "help":
  case "--help":
  default:
    console.log("Usage: update.js [command] [repoList]");
    console.log("  (Deno only — no rg / sd / fd required)");
    console.log("Examples:");
    console.log("  update.js bootstrap");
    console.log("  update.js build list/tfjs.lst");
    console.log("  update.js grep list/all.lst title src/index.html");
    console.log("  update.js footer music list/music.lst");
    console.log("  update.js footer music list/music.lst --commit");
}
