#!/usr/bin/env node
'use strict';
// Builds the Transport Desk 0.5.7.6 manual as a large-print Letter PDF with Playwright Chromium (page.pdf).
//   node docs/manual-057/build-pdf.cjs
// Input:  manual.md and quickstart-*.md in this folder, images in images/ (made by prepare-images.py).
// Output: TD-Complete-Installation-and-Operations-0.5.7.6.pdf and one TD-Quick-Start-<Role>-0.5.7.6.pdf per role.
// The table of contents gets its page numbers from a first rendering (read back with pdftotext from poppler-utils);
// without pdftotext the contents are listed without page numbers. Fonts: Liberation Sans / Arial / DejaVu Sans
// (no Mac-only fonts). Markdown subset: headings, paragraphs, lists (one nested level), tables, images
// ![caption](file){w=NN}, "> " notes, inline **bold**, *italic*, `code`, and raw HTML lines.
const fs = require('node:fs'), path = require('node:path'), {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');

const here = __dirname;
const OUT = path.join(here, 'TD-Complete-Installation-and-Operations-0.5.7.7.pdf');
const ROLES = ['requester', 'approver', 'mover', 'administrator'];

// ---- Markdown subset to HTML ----------------------------------------------------------------------------
const esc = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
}
// Long SAP names (TMW_GET_LOCAL_TP_BUFFER) may wrap after "_" or "/" in table cells.
const cell = text => inline(text).replace(/([A-Z0-9])_(?=[A-Z0-9])/g, '$1_<wbr>').replace(/\/(?=[A-Z])/g, '/<wbr>');
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function convert(markdown, state) {
  const lines = markdown.replace(/\r/g, '').split('\n'), html = [];
  let i = 0;
  const isBlockStart = l => /^(#{1,3} |!\[|\||> |\s*(\d+\.|-) |<)/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = line.match(/^(#{1,3}) (.*)$/))) {
      const level = m[1].length, text = m[2].trim(), id = 'h-' + slug(text) + '-' + (state.headings.length);
      state.headings.push({level, text, id, kind: state.kind});
      html.push('<h' + level + ' id="' + id + '">' + inline(text) + '</h' + level + '>');
      i++; continue;
    }
    if ((m = line.match(/^!\[(.*)\]\((.*?)\)(\{w=(\d+)\})?\s*$/))) {
      state.figure++;
      const width = m[4] ? ' style="width:' + m[4] + '%"' : '';
      html.push('<figure><img src="' + esc(m[2]) + '"' + width + ' alt=""><figcaption><b>Figure ' + state.figure + '.</b> ' + inline(m[1]) + '</figcaption></figure>');
      i++; continue;
    }
    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) { rows.push(lines[i].trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim())); i++; }
      const [head, , ...body] = rows;
      html.push('<table class="cols-' + head.length + '"><thead><tr>' + head.map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>' +
        body.map(r => '<tr>' + r.map(c => '<td>' + cell(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    if (line.startsWith('> ')) {
      const parts = [];
      while (i < lines.length && lines[i].startsWith('> ')) parts.push(lines[i++].slice(2));
      html.push('<div class="note">' + inline(parts.join(' ')) + '</div>');
      continue;
    }
    if (/^(\d+\.|-) /.test(line)) {
      const ordered = /^\d+\./.test(line), items = [];
      while (i < lines.length && (/^(\d+\.|-) /.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) {
        if (/^(\d+\.|-) /.test(lines[i])) { if (/^\d+\./.test(lines[i]) !== ordered) break; items.push({text: lines[i].replace(/^(\d+\.|-) /, ''), sub: [], start: Number(lines[i].match(/^(\d+)\./)?.[1])}); }
        else if (/^\s+(\d+\.|-) /.test(lines[i])) items.at(-1).sub.push(lines[i].trim().replace(/^(\d+\.|-) /, ''));
        else items.at(-1).text += ' ' + lines[i].trim();
        i++;
      }
      const start = ordered && items[0].start > 1 ? ' start="' + items[0].start + '"' : '';
      html.push((ordered ? '<ol' + start + '>' : '<ul>') + items.map(item => '<li>' + inline(item.text) +
        (item.sub.length ? '<ul>' + item.sub.map(s => '<li>' + inline(s) + '</li>').join('') + '</ul>' : '') + '</li>').join('') + (ordered ? '</ol>' : '</ul>'));
      continue;
    }
    if (line.startsWith('<')) { html.push(line); i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) para.push(lines[i++].trim());
    html.push('<p>' + inline(para.join(' ')) + '</p>');
  }
  return html.join('\n');
}

// ---- Page layout ---------------------------------------------------------------------------------------
const CSS = `
@page { size: Letter; margin: 0.6in 0.65in 0.8in 0.65in; }
@page landscape { size: Letter landscape; margin: 0.5in 0.5in 0.75in 0.5in; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Liberation Sans", Arial, Helvetica, "DejaVu Sans", sans-serif; font-size: 15pt; line-height: 1.38; color: #1d2d3e; margin: 0; }
h1 { font-size: 25pt; color: #0b3d75; break-before: page; margin: 0 0 10pt; padding-bottom: 6pt; border-bottom: 3px solid #0064d9; }
h2 { font-size: 19pt; color: #0b3d75; margin: 18pt 0 6pt; break-after: avoid; }
h3 { font-size: 16.5pt; margin: 14pt 0 4pt; break-after: avoid; }
p { margin: 0 0 9pt; }
ol, ul { margin: 0 0 9pt; padding-left: 26pt; }
li { margin: 0 0 4pt; }
li > ul { margin-top: 4pt; }
code { font-family: "DejaVu Sans Mono", "Liberation Mono", monospace; font-size: 13pt; background: #eef1f4; padding: 0 3pt; border-radius: 3pt; }
strong { color: #0f1f2e; }
table { width: 100%; border-collapse: collapse; margin: 6pt 0 12pt; font-size: 13pt; line-height: 1.3; }
th, td { border: 1px solid #b9c4cf; padding: 4pt 6pt; vertical-align: top; text-align: left; overflow-wrap: break-word; }
th { background: #e3ecf6; }
tr { break-inside: avoid; }
thead { display: table-header-group; }
figure { margin: 10pt 0 14pt; text-align: center; break-inside: avoid; }
figure img { max-width: 100%; max-height: 4.9in; border: 1px solid #b9c4cf; border-radius: 4pt; object-fit: contain; }
figcaption { font-size: 13pt; color: #33475b; margin-top: 5pt; text-align: left; }
.note { border-left: 5px solid #e76500; background: #fff4e5; padding: 8pt 11pt; margin: 8pt 0 12pt; border-radius: 4pt; break-inside: avoid; }
.landscape { page: landscape; }
.landscape table { font-size: 11pt; line-height: 1.25; table-layout: fixed; }
.landscape table.cols-10 th:nth-child(1) { width: 10%; } .landscape table.cols-10 th:nth-child(2) { width: 8%; }
.landscape table.cols-10 th:nth-child(3) { width: 17%; } .landscape table.cols-10 th:nth-child(4) { width: 7%; }
.landscape table.cols-10 th:nth-child(5) { width: 15.5%; } .landscape table.cols-10 th:nth-child(6) { width: 14%; }
.landscape table.cols-10 th:nth-child(7) { width: 7%; } .landscape table.cols-10 th:nth-child(8) { width: 4.5%; }
.landscape table.cols-10 th:nth-child(9) { width: 7.5%; } .landscape table.cols-10 th:nth-child(10) { width: 9.5%; }
.landscape th, .landscape td { padding: 3pt 4pt; }
.cover { height: 9in; display: flex; flex-direction: column; justify-content: center; }
.cover img { width: 2.2in; margin-bottom: 24pt; }
.cover .t1 { font-size: 36pt; font-weight: bold; color: #0b3d75; }
.cover .t2 { font-size: 22pt; margin-top: 8pt; }
.cover .t3 { font-size: 15pt; margin-top: 30pt; color: #556b82; }
.toc { break-before: page; }
.toc h1 { break-before: auto; }
.toc ol { list-style: none; padding: 0; }
.toc li { display: flex; align-items: baseline; margin: 0 0 3pt; font-size: 14pt; }
.toc li.l1 { font-weight: bold; margin-top: 7pt; }
.toc li.l2 { padding-left: 22pt; font-size: 13pt; }
.toc .dots { flex: 1; border-bottom: 1.5px dotted #8a99a8; margin: 0 6pt; transform: translateY(-4pt); }
.toc-end { color: #fff; font-size: 2pt; }
.card h1 { break-before: page; font-size: 26pt; margin-bottom: 10pt; }
.card { font-size: 16pt; line-height: 1.33; }
.card li { margin-bottom: 3pt; }
.card p { margin-bottom: 6pt; }
.single h1 { break-before: auto; }
`;
const footer = title => '<div style="width:100%;font-size:10pt;font-family:Arial,sans-serif;color:#556b82;padding:0 0.65in;display:flex;justify-content:space-between">' +
  '<span>' + title + '</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>';

function documentHtml(pages) {
  const state = {headings: [], figure: 0, kind: 'main'};
  const main = convert(fs.readFileSync(path.join(here, 'manual.md'), 'utf8').replace(/^---[\s\S]*?---\n/, ''), state);
  state.kind = 'appendix';
  const appendixTitle = 'Appendix: Quick-start cards';
  state.headings.push({level: 1, text: appendixTitle, id: 'appendix', kind: 'appendix-title'});
  const cards = ROLES.map(role => '<section class="card">' + convert(fs.readFileSync(path.join(here, 'quickstart-' + role + '.md'), 'utf8'), state) + '</section>').join('\n');
  const toc = state.headings.filter(h => h.level <= 2).map(h => '<li class="l' + h.level + '"><span>' + inline(h.text) + '</span><span class="dots"></span><span>' +
    (pages ? pages.get(h.id) ?? '' : '00') + '</span></li>').join('');
  const logo = path.join(here, '..', '..', 'td-native', 'TD-Client', 'client', 'td-approved-logo.png');
  return '<!doctype html><html><head><meta charset="utf-8"><style>' + CSS + '</style></head><body>' +
    '<section class="cover">' + (fs.existsSync(logo) ? '<img src="' + require('node:url').pathToFileURL(logo).href + '" alt="">' : '') +
    '<div class="t1">Transport Desk 0.5.7.7</div><div class="t2">Complete Installation and Operations Manual</div>' +
    '<div class="t3">TD Server · TD Client · TD Simulator · TD Owner<br>Mac · Windows · Ubuntu 24.04<br>Screenshots from the 0.5.7.7 app</div></section>' +
    '<section class="toc"><h1>Contents</h1><ol>' + toc + '</ol><div class="toc-end">__TOC_END__</div></section>' +
    main + '<h1 id="appendix">' + appendixTitle + '</h1><p>One page for each role. Print the page each person needs.</p>' + cards + '</body></html>';
}

function headingsOf() {
  const state = {headings: [], figure: 0, kind: 'main'};
  convert(fs.readFileSync(path.join(here, 'manual.md'), 'utf8').replace(/^---[\s\S]*?---\n/, ''), state);
  state.headings.push({level: 1, text: 'Appendix: Quick-start cards', id: 'appendix'});
  for (const role of ROLES) convert(fs.readFileSync(path.join(here, 'quickstart-' + role + '.md'), 'utf8'), state);
  return state.headings;
}

// Page number of each heading, read back from the first rendering.
function pageNumbers(pdf) {
  let text;
  try { text = execFileSync('pdftotext', ['-layout', pdf, '-'], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024}); }
  catch { console.log('pdftotext not found: the contents are listed without page numbers.'); return null; }
  const pages = text.split('\f').map(page => page.split('\n').map(line => line.replace(/\s+/g, ' ').trim()));
  const norm = s => s.replace(/\*\*/g, '').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  let from = pages.findIndex(page => page.some(line => line.includes('__TOC_END__'))) + 1;
  const result = new Map();
  for (const heading of headingsOf().filter(h => h.level <= 2)) {
    const want = norm(heading.text).slice(0, 30);
    for (let p = from; p < pages.length; p++) {
      if (pages[p].some(line => line.startsWith(want))) { result.set(heading.id, p + 1); from = p; break; }
    }
    if (!result.has(heading.id)) console.log('Page not found for heading: ' + heading.text);
  }
  return result;
}

async function render(browser, html, file, title) {
  const page = await browser.newPage();
  // Loaded from a file in this folder, so the images (relative paths) load.
  const temporary = path.join(here, '.build.html');
  fs.writeFileSync(temporary, html);
  await page.goto(require('node:url').pathToFileURL(temporary).href, {waitUntil: 'load'});
  fs.rmSync(temporary, {force: true});
  await page.evaluate(() => Promise.all([...document.images].map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r; }))));
  // Page size and margins come from the CSS @page rules (named page "landscape" for wide tables).
  await page.pdf({path: file, preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true,
    headerTemplate: '<span></span>', footerTemplate: footer(title)});
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    const title = 'Transport Desk 0.5.7.7 — Installation and Operations';
    const first = path.join(here, '.first-pass.pdf');
    await render(browser, documentHtml(null), first, title);
    const pages = pageNumbers(first);
    fs.rmSync(first, {force: true});
    await render(browser, documentHtml(pages), OUT, title);
    console.log('Wrote ' + OUT + ' (' + Math.round(fs.statSync(OUT).size / 1024) + ' KB)');
    for (const role of ROLES) {
      const state = {headings: [], figure: 0, kind: 'card'};
      const body = convert(fs.readFileSync(path.join(here, 'quickstart-' + role + '.md'), 'utf8'), state);
      const file = path.join(here, 'TD-Quick-Start-' + role[0].toUpperCase() + role.slice(1) + '-0.5.7.7.pdf');
      await render(browser, '<!doctype html><html><head><meta charset="utf-8"><style>' + CSS + '</style></head><body><section class="card single">' + body + '</section></body></html>', file, 'Transport Desk 0.5.7.7 — Quick start');
      console.log('Wrote ' + file);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

