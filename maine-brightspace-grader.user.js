// ==UserScript==
// @name         Maine Brightspace Assignment Grader (Cindy)
// @namespace    mschurmann.maine.cindy
// @version      1.2.1
// @downloadURL  https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/maine-brightspace-grader.user.js
// @updateURL    https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/maine-brightspace-grader.user.js
// @description  University of Maine Brightspace assignment evaluation pages: walk every student, collect their submissions and files for Claude, then pick the rubric levels from a JSON file and write a short overall feedback note pointing to the rubric.
// @match        https://courses.maine.edu/d2l/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @grant        GM_info
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // Name used to sign the overall feedback. Change it here if needed.
  const SIGNATURE = 'Cindy';
  // Overall feedback for every graded student: first name, Claude's reasons for any points missed
  // (the "missed" text in the JSON), this line, then the signature.
  const FEEDBACK_LINE = 'Please review the rubric for feedback on each grading criterion.';
  // Used instead of FEEDBACK_LINE when the student earned the top level on every criterion.
  const FULL_MARKS_LINE = 'Excellent submission! Great work on every part of this assignment.';
  const escHtml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const feedbackFor = (name, missed) => {
    const paras = String(missed || '').split(/\n\s*\n/).map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const first = `<p>${String(name || '').split(/\s+/)[0]},</p>`;
    if (!paras.length) return first + `<p>${FULL_MARKS_LINE}</p><p>${SIGNATURE}</p>`;
    return first + paras.map(x => `<p>${escHtml(x)}</p>`).join('') + `<p>${FEEDBACK_LINE}</p><p>${SIGNATURE}</p>`;
  };
  const SIG_RE = new RegExp('<p[^>]*>\\s*' + SIGNATURE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*<\\/p>', 'i');

  // Final project papers. When the paper comment box is ticked for a discussion, the script finds
  // which paper the student wrote about and adds that comment to the overall feedback.
  // "title" words count 3 points each, "words" count 1 point each; the highest score wins.
  const PAPERS = [];   // not used in Maine
  const paperKey = topic => 'dg_paper::' + norm(topic);
  const paperOn = topic => !!GM_getValue(paperKey(topic), /final project/i.test(topic || ''));
  const findPaperByName = n => PAPERS.find(x => norm(x.name) === norm(n)) || null;
  // Score the student's own threads (not replies to classmates), falling back to all posts.
  function detectPaper(posts) {
    const own = (posts || []).filter(x => !x.isReply);
    const text = (own.length ? own : (posts || [])).map(x => (x.title || '') + '\n' + (x.body || '')).join('\n');
    const scored = PAPERS.map(x => ({ x, n: 3 * ((text.match(x.title) || []).length) + ((text.match(x.words) || []).length) }))
      .sort((a, b) => b.n - a.n);
    if (!scored[0].n || (scored[1] && scored[1].n === scored[0].n)) return null;
    return scored[0].x;
  }
  // Put the paper comment right after the greeting paragraph, or build the feedback if there is none.
  function withPaperComment(html, paper, name) {
    const first = String(name || '').split(/\s+/)[0];
    if (!html) return `<p>${first},</p><p>${paper.comment}</p><p>Please review the rubric for additional information for each grading criteria.</p><p>${SIGNATURE}</p>`;
    if (htmlText(html).includes(paper.comment.slice(0, 40))) return html;
    const end = html.indexOf('</p>');
    return end >= 0 ? html.slice(0, end + 4) + `<p>${paper.comment}</p>` + html.slice(end + 4) : `<p>${paper.comment}</p>` + html;
  }

  const W = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;
  const K = { cap: 'dg_capture', run: 'dg_collecting', json: 'dg_json', auto: 'dg_autofill', due: 'dg_due::' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

  /* ------------------------------------------------------------------ */
  /* Deep DOM helpers (Brightspace hides almost everything in shadow DOM) */
  /* ------------------------------------------------------------------ */
  const SKIP = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|SVG|PATH|D2L-ICON)$/i;
  const BLOCK = /^(DIV|P|LI|UL|OL|H[1-6]|TR|TABLE|SECTION|ARTICLE|HEADER|FOOTER|BLOCKQUOTE|PRE|TD|TH|LABEL|BODY|MAIN|NAV|ASIDE)$/;

  function childrenOf(n) {
    if (n.nodeType === 1) {
      if (n.shadowRoot) return Array.from(n.shadowRoot.childNodes);
      if (n.tagName === 'SLOT') {
        const a = n.assignedNodes({ flatten: true });
        if (a.length) return a;
      }
      if (n.tagName === 'IFRAME') {
        try { const d = n.contentDocument; if (d && d.body) return [d.body]; } catch (e) { /* cross origin */ }
        return [];
      }
    }
    return Array.from(n.childNodes || []);
  }

  function isHidden(el) {
    try {
      const cs = el.ownerDocument.defaultView.getComputedStyle(el);
      return cs.display === 'none' || cs.visibility === 'hidden';
    } catch (e) { return false; }
  }

  // Rendered text of a subtree as trimmed lines, crossing shadow roots, slots and same origin iframes.
  function deepLines(root, checkHidden) {
    const out = [];
    (function walk(n) {
      if (n.nodeType === 3) { out.push(n.nodeValue); return; }
      if (n.nodeType !== 1 && n.nodeType !== 11 && n.nodeType !== 9) return;
      let block = false;
      if (n.nodeType === 1) {
        if (SKIP.test(n.tagName)) return;
        if (n.tagName === 'BR') { out.push('\n'); return; }
        if (n.id === 'mg-panel') return;
        if (checkHidden && n.tagName !== 'SLOT' && isHidden(n)) return;
        block = BLOCK.test(n.tagName) || n.tagName.includes('-');
      }
      if (block) out.push('\n');
      for (const c of childrenOf(n)) walk(c);
      if (block) out.push('\n');
    })(root);
    return out.join('').replace(/[ \t ]+/g, ' ').split('\n').map(s => s.trim()).filter(Boolean);
  }

  // Every element in the composed tree matching pred.
  function deepAll(root, pred) {
    const acc = [];
    (function walk(n) {
      if (n.nodeType === 1) {
        if (n.id === 'mg-panel') return;
        if (pred(n)) acc.push(n);
        if (n.shadowRoot) walk(n.shadowRoot);
        if (n.tagName === 'IFRAME') { try { const d = n.contentDocument; if (d) walk(d); } catch (e) { /* ignore */ } }
      }
      const kids = n.childNodes || [];
      for (let i = 0; i < kids.length; i++) walk(kids[i]);
    })(root);
    return acc;
  }

  function parentOf(n) {
    if (!n) return null;
    if (n.parentNode && n.parentNode.nodeType === 11 && n.parentNode.host) return n.parentNode.host;
    if (n.parentElement) return n.parentElement;
    const doc = n.nodeType === 9 ? n : (n.parentNode && n.parentNode.nodeType === 9 ? n.parentNode : null);
    if (doc) { try { return doc.defaultView && doc.defaultView.frameElement; } catch (e) { return null; } }
    return null;
  }

  function containsDeep(region, el) {
    for (let n = el; n; n = parentOf(n)) if (n === region) return true;
    return false;
  }

  const directText = el => Array.from(el.childNodes || []).filter(c => c.nodeType === 3).map(c => c.nodeValue).join(' ').replace(/\s+/g, ' ').trim();
  const labelOf = el => (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('label') || el.getAttribute('text'))) || '';
  const isVis = el => { try { return el.getClientRects().length > 0; } catch (e) { return false; } };

  function findAnchors(text) {
    const t = norm(text);
    return deepAll(document, el => norm(directText(el)) === t || norm(labelOf(el)) === t);
  }

  function download(name, text, type) {
    const b = new Blob([text], { type: type || 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  /* ------------------------------------------------------------------ */
  /* Reading the evaluation page                                          */
  /* ------------------------------------------------------------------ */
  const USER_RE = /^User\s+(\d+)\s+of\s+(\d+)$/i;
  const DATE_RE = /(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4}),?\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*([AP]M)/i;
  const MONTHS = { january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11 };
  const UI_RE = /^(Reply|Quote|Edit|Delete|Flag|Rate|Read More|Show More|Show Less|Expand|Collapse|Subscribe|Unsubscribe|Mark as (Un)?Read|Unread|Posts|Sort:.*|More Actions|Actions for .*|Copy Post|Move Post|View Thread|Go to Thread|Open in New Window)$/i;

  function parseDate(m) {
    let h = (+m[4]) % 12;
    if (/pm/i.test(m[6])) h += 12;
    const mon = MONTHS[m[1].toLowerCase()];
    if (mon === undefined) return null;
    return new Date(+m[3], mon, +m[2], h, +m[5]).getTime();
  }

  function getContext() {
    const lines = deepLines(document.body, false);
    const ctx = { idx: null, total: null, name: '', topic: '', course: '', mode: 'discussion' };
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(USER_RE);
      if (m) { ctx.idx = +m[1]; ctx.total = +m[2]; break; }
    }
    const BAD_NAME = /profile card|close|press enter|profile image|evaluation|filter|posts?:|user \d+/i;
    const okName = n => n && n.length <= 60 && /[a-z]/i.test(n) && !BAD_NAME.test(n);
    const lcb = deepAll(document, el => el.classList && el.classList.contains('d2l-consistent-evaluation-lcb-user-name'))[0];
    if (lcb) { const n = (lcb.getAttribute('aria-label') || lcb.textContent || '').replace(/\s+/g, ' ').trim(); if (okName(n)) ctx.name = n; }
    if (!ctx.name) {
      const h = lines.map(l => l.match(/^Evaluation for (.+?) on /i)).find(Boolean);
      if (h && okName(h[1])) ctx.name = h[1].trim();
    }
    if (!ctx.name) {
      const t = (document.title || '').match(/Evaluation\s*[\-\u2013\u2014]\s*(.+?)\s*[\-\u2013\u2014]\s/i);
      if (t && okName(t[1])) ctx.name = t[1].trim();
    }
    const back = lines.findIndex(l => /^Back to (Assess Topic|Submissions)$/i.test(l));
    ctx.mode = 'assignment';   // the Maine grader handles assignments only
    ctx.looksLikeDiscussion = back >= 0 && /Assess Topic/i.test(lines[back]);
    // Title and course from Brightspace's own title elements; fall back to the tab title, then the text after the back link.
    const tEl = deepAll(document, el => el.id === 'titleName')[0];
    const cEl = deepAll(document, el => el.id === 'subtitleName')[0];
    if (tEl) ctx.topic = tEl.textContent.replace(/\s+/g, ' ').trim();
    if (cEl) ctx.course = cEl.textContent.replace(/\s+/g, ' ').trim();
    if (!ctx.topic) {
      const h = lines.map(l => l.match(/^Evaluation for .+? on (.+)$/i)).find(Boolean);
      if (h) ctx.topic = h[1].trim();
    }
    if (!ctx.topic) {
      const t = (document.title || '').split(/\s+[\-\u2013\u2014]\s+/);
      if (t.length >= 3) ctx.topic = t.slice(2).join(' - ').trim();
    }
    if (!ctx.topic && back >= 0) {
      const after = lines.slice(back + 1).filter(l => !/^Back( to .*)?$/i.test(l));
      ctx.topic = after[0] || ''; ctx.course = ctx.course || after[1] || '';
    }
    // Fallback name: the line right after the avatar initials ("CD" then "Cody Durant").
    for (let i = 1; !ctx.name && i < lines.length; i++) {
      const ini = lines[i - 1];
      if (!/^[A-Z]{1,3}$/.test(ini)) continue;
      const nm = lines[i];
      if (!okName(nm)) continue;
      const parts = nm.split(/\s+/).filter(Boolean);
      const calc = (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
      if (calc === ini || (ini[0] === calc[0] && ini.slice(-1) === calc.slice(-1))) { ctx.name = nm; break; }
    }
    if (!ctx.name) {
      const u = lines.findIndex(l => USER_RE.test(l));
      for (let i = u + 1; u >= 0 && i < Math.min(lines.length, u + 8); i++) {
        if (okName(lines[i]) && /^[A-Za-z'.\- ]{3,50}$/.test(lines[i]) && lines[i].split(' ').length >= 2 && lines[i].split(' ').length <= 4) { ctx.name = lines[i]; break; }
      }
    }
    return ctx;
  }

  const FORBID = /Overall (Score|Grade|Feedback)|Back to (Assess Topic|Submissions)|User \d+ of \d+/i;

  function evidenceRegion() {
    let anchor = deepAll(document, el => /^posts?\s*:\s*\d+\s+threads?/i.test(directText(el)))[0];
    if (!anchor) anchor = deepAll(document, el => el.children && el.children.length <= 4 && /^\s*posts?\s*:\s*\d+\s+threads?/i.test(el.textContent || ''))[0];
    if (!anchor) anchor = deepAll(document, el => /^Submission\s+\d+$/i.test(directText(el)))[0];
    if (!anchor && getContext().mode === 'discussion') anchor = deepAll(document, el => DATE_RE.test(directText(el)))[0];
    if (!anchor) return null;
    let best = anchor;
    let n = anchor;
    for (let k = 0; k < 40; k++) {
      n = parentOf(n);
      if (!n || n === document.body || n === document.documentElement) break;
      const t = deepLines(n, true);
      if (FORBID.test(t.join('\n'))) break;
      best = n;
    }
    return best;
  }
  function getPostsLines() {
    const r = evidenceRegion();
    return r ? deepLines(r, true) : [];
  }

  const REPLIED_RE = /^Replied in thread/i;
  function parsePosts(lines) {
    lines = lines.filter(l => !/^[,.;:]$/.test(l));
    const dIdx = [];
    lines.forEach((l, i) => { if (DATE_RE.test(l)) dIdx.push(i); });
    const posts = [];
    dIdx.forEach((di, k) => {
      const line = lines[di];
      const m = line.match(DATE_RE);
      const inlineTitle = m.index > 0;
      const title = inlineTitle ? line.slice(0, m.index).trim() : (lines[di - 1] || '');
      const before = inlineTitle ? lines[di - 1] : lines[di - 2];
      const isReply = /^re\s*:/i.test(title) || REPLIED_RE.test(before || '');
      const next = dIdx[k + 1];
      let end = next === undefined ? lines.length : next;
      if (next !== undefined) {
        if (lines[next].match(DATE_RE).index === 0) end = next - 1;
        if (end > 0 && REPLIED_RE.test(lines[end - 1] || '')) end -= 1;
      }
      const body = lines.slice(di + 1, Math.max(di + 1, end)).filter(l => !UI_RE.test(l) && !REPLIED_RE.test(l));
      posts.push({ title, dateText: m[0], time: parseDate(m), isReply, repliedTo: isReply && before ? before.replace(REPLIED_RE, '').trim() : '', body: body.join('\n') });
    });
    return posts;
  }

  // Assignment submissions as shown in the left panel:
  // "Submission 1" / date / file name / "PDF • 230.6 KB" / "Turnitin Similarity Report" / "51 %" ...
  const FILE_META_RE = /^([A-Za-z0-9]{1,6})\s*[\u2022\u00b7]\s*([\d.,]+\s*[KMG]?B)$/i;
  const SUB_UI_RE = /^(Unevaluated|Evaluated|Draft|Published|Turnitin Similarity Report|Turnitin Online Grading|No Score|Download all files|User Submissions|Download|View|More Actions|Mark as Read|Flag|Unread|Read|\d+\s*%)$/i;
  function parseSubmissions(lines) {
    const subs = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^Submission\s+\d+$/i.test(l)) { cur = { label: l, dateText: '', time: null, files: [], text: [] }; subs.push(cur); continue; }
      if (!cur) continue;
      const m = l.match(DATE_RE);
      if (m && !cur.time) { cur.dateText = m[0]; cur.time = parseDate(m); continue; }
      const f = l.match(FILE_META_RE);
      if (f) {
        const name = lines[i - 1] || '(file)';
        if (cur.text[cur.text.length - 1] === name) cur.text.pop();
        cur.files.push({ name, type: f[1].toUpperCase(), size: f[2] });
        continue;
      }
      // Brightspace also renders it as separate pieces: name, "DOCX", ",", "29.7 KB"
      if (/^[A-Z0-9]{2,6}$/.test(l) && i > 0) {
        let j = i + 1;
        while (j < lines.length && /^[,.;]$/.test(lines[j])) j++;
        const sz = (lines[j] || '').match(/^([\d.,]+\s*[KMG]?B)$/i);
        if (sz) {
          const name = lines[i - 1] || '(file)';
          if (cur.text[cur.text.length - 1] === name) cur.text.pop();
          cur.files.push({ name, type: l, size: sz[1] });
          i = j;
          continue;
        }
      }
      if (/^[,.;]$/.test(l)) continue;
      if (/^Turnitin Similarity Report$/i.test(l)) {
        const sim = (lines[i + 1] || '').match(/^(\d+)\s*%$/);
        if (sim && cur.files.length) { cur.files[cur.files.length - 1].similarity = sim[1] + '%'; i++; }
        continue;
      }
      if (SUB_UI_RE.test(l)) continue;
      cur.text.push(l);
    }
    subs.forEach(x => { x.text = x.text.join('\n').trim(); });
    return subs;
  }
  const firstSubmissionTime = subs => (subs || []).map(x => x.time).filter(Boolean).sort((a, b) => a - b)[0] || null;

  // Save every submitted file as "Student Name - file name.ext". Falls back to Brightspace's own
  // "Download all files" button if the file links cannot be read.
  const safeName = t => String(t || '').replace(/[\\/:*?"<>|#&']+/g, ' ').replace(/\s+/g, ' ').trim();
  function fileLinks() {
    const region = evidenceRegion();
    if (!region) return [];
    const seen = new Set();
    return deepAll(region, el => {
      const href = el.getAttribute && (el.getAttribute('href') || '');
      return href && !/^(#|javascript:)/i.test(href) && /\/d2l\//i.test(href) && !/\/profile|\/email|similarity|turnitin|originality/i.test(href);
    }).map(el => ({ href: new URL(el.getAttribute('href'), location.href).href, text: (labelOf(el) || deepLines(el, false).join(' ')).replace(/\s*\(opens in a new (tab|window)\)\s*/i, '').trim() }))
      .filter(x => !seen.has(x.href) && seen.add(x.href));
  }
  function filenameFrom(resp, fallback) {
    const cd = resp.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
    return fallback;
  }
  // Full file names with extensions, from the learner bar's "User Submissions" list.
  function submissionFileNames() {
    return deepAll(document, el => el.tagName === 'OPTION' && el.classList && el.classList.contains('select-option'))
      .map(o => (o.getAttribute('label') || o.textContent || '').trim()).filter(Boolean);
  }
  function attachmentLinks() {
    const region = evidenceRegion() || document;
    return deepAll(region, el => el.tagName === 'A' && /click to download attachment/i.test(labelOf(el)))
      .map(el => ({ el, name: labelOf(el).replace(/^click to download attachment\s*/i, '').trim() }));
  }
  // Clicks an element and catches the address Brightspace tries to download, without letting the browser save it.
  async function captureDownload(clickTarget, waitMs) {
    const pw = W;
    let url = null, blob = null;
    const origOpen = pw.open;
    const origAClick = pw.HTMLAnchorElement.prototype.click;
    const origCreate = pw.URL.createObjectURL;
    const onClick = ev => {
      const path = ev.composedPath ? ev.composedPath() : [ev.target];
      const a = path.find(n => n && n.tagName === 'A' && n.getAttribute && n.getAttribute('href') && !/^(#|javascript:)/i.test(n.getAttribute('href')));
      if (a) { url = a.href; ev.preventDefault(); ev.stopPropagation(); }
    };
    try {
      pw.open = function (u) { if (u) url = new URL(u, location.href).href; return null; };
      pw.URL.createObjectURL = function (obj) {
        const u = origCreate.apply(this, arguments);
        try { if (obj && typeof obj.size === 'number' && obj.size > 0) { blob = obj; url = u; } } catch (e) { /* ignore */ }
        return u;
      };
      pw.HTMLAnchorElement.prototype.click = function () {
        const h = this.getAttribute('href');
        if (h && !/^(#|javascript:)/i.test(h)) { url = this.href; if (this.download && !blob) this._dgName = this.download; return; }
        return origAClick.apply(this, arguments);
      };
      pw.document.addEventListener('click', onClick, true);
      clickEl(clickTarget);
      const limit = Math.ceil((waitMs || 20000) / 200);
      for (let i = 0; i < limit && !url && !blob; i++) await sleep(200);   // zips can take a while to build
    } finally {
      pw.open = origOpen;
      pw.HTMLAnchorElement.prototype.click = origAClick;
      pw.URL.createObjectURL = origCreate;
      pw.document.removeEventListener('click', onClick, true);
    }
    return { url, blob };
  }
  async function fetchUrl(url, fallbackName) {
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) return null;
    const type = resp.headers.get('content-type') || '';
    const cd = resp.headers.get('content-disposition') || '';
    if (/text\/html/i.test(type) && !/attachment/i.test(cd) && !/\.html?$/i.test(fallbackName || '')) return null;
    const blob = await resp.blob();
    return { fname: filenameFrom(resp, fallbackName || 'file'), blob };
  }
  const downloadAllButton = () => deepAll(document, el => el.id === 'download-all-button' || (/^download all files$/i.test(labelOf(el)) && /^D2L-BUTTON-SUBTLE$/i.test(el.tagName)))[0] || null;

  // Collect All: press "Download all files" and try to catch the zip so it can go into the combined zip.
  // If Brightspace downloads it in a way that cannot be caught, its own zip (named with the student) is saved instead.
  async function fetchStudentFiles(studentName) {
    const btn = downloadAllButton();
    if (!btn) return { got: [], how: 'none' };
    let cap = { url: null, blob: null };
    try { cap = await captureDownload(btn, 12000); } catch (e) { /* none */ }
    const zipName = `${safeName(studentName)} submission files.zip`;
    if (cap.blob) return { got: [{ fname: zipName, blob: cap.blob }], how: 'caught' };
    const url = cap.url;
    if (!url) return { got: [], how: 'brightspace' };          // Brightspace saved its own zip
    try {
      const f = await fetchUrl(url, zipName);
      if (f) {
        if (!/\.[a-z0-9]{2,5}$/i.test(f.fname)) f.fname += '.zip';
        return { got: [f], how: 'caught' };
      }
    } catch (e) { /* fall through */ }
    clickEl(btn);                                               // could not fetch it: let Brightspace save it
    await sleep(2500);
    return { got: [], how: 'brightspace' };
  }
  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  // Collect This Student: press Brightspace's "Download all files"; its zip is named with the student.
  async function downloadStudentFiles() {
    const btn = downloadAllButton();
    if (!btn) return 'no "Download all files" button on this page';
    clickEl(btn);
    await sleep(2500);
    return 'Brightspace "Download all files" zip saved (named with the student)';
  }
  // Files gathered during Collect All, by student position; zipped with the export at the end.
  const zipBuffer = {};

  // Brightspace rubric (d2l-rubric-criterion-mobile / d2l-rubric-criterion) read directly.
  function rubricCriteria() {
    return deepAll(document, el => /^D2L-RUBRIC-CRITERION(-MOBILE)?$/.test(el.tagName) && el.shadowRoot).map(el => {
      const n = deepAll(el.shadowRoot, x => x.id === 'criterion-name-text' || x.id === 'criterion-name')[0];
      return { el, name: n ? n.textContent.replace(/\s+/g, ' ').trim() : '' };
    }).filter(x => x.name);
  }
  // Open any collapsed rubric panel so its criteria can be clicked.
  async function ensureRubricOpen() {
    const panels = deepAll(document, el => el.tagName === 'D2L-COLLAPSIBLE-PANEL' && el.shadowRoot &&
      deepAll(el, x => x.classList && x.classList.contains('d2l-collapsible-panel-opener')).length);
    let opened = false;
    for (const pnl of panels) {
      const crit = deepAll(parentOf(pnl) || pnl, el => /^D2L-RUBRIC-CRITERION(-MOBILE)?$/.test(el.tagName))[0];
      const isOpen = pnl.hasAttribute('expanded') || (crit && isVis(crit));
      if (isOpen) continue;
      const opener = deepAll(pnl, x => x.classList && x.classList.contains('d2l-collapsible-panel-opener'))[0];
      if (opener) { opener.click(); opened = true; }
    }
    if (opened) await sleep(1200);
    const any = rubricCriteria()[0];
    if (any && !isVis(any.el)) {
      const ex = deepAll(document, el => /expand/i.test(labelOf(el)) && /rubric/i.test(labelOf(el)))[0];
      if (ex) { clickEl(ex); await sleep(1200); }
    }
    return rubricCriteria();
  }
  const levelEls = root => deepAll(root, el => el.getAttribute && el.getAttribute('role') === 'radio' && el.classList && el.classList.contains('level'));
  const levelText = el => deepLines(el, false).join(' ').trim();
  const levelName = el => levelText(el).split(/[,:]/)[0].trim();
  function findCriterion(name) {
    const c = norm(name), list = rubricCriteria();
    return list.find(x => norm(x.name) === c) || list.find(x => norm(x.name).startsWith(c) || c.startsWith(norm(x.name))) || null;
  }
  function selectedLevelText(critEl) {
    const t = critEl.shadowRoot && deepAll(critEl.shadowRoot, x => x.classList && x.classList.contains('level-text'))[0];
    return t ? norm(t.textContent) : '';
  }
  function isSelected(crit, lvl, lv) {
    if (lvl.getAttribute('aria-checked') === 'true') return true;
    if (lvl.classList && (lvl.classList.contains('selected') || lvl.classList.contains('checked'))) return true;
    const t = selectedLevelText(crit.el);
    return t === lv || t.startsWith(lv + ' ') || t.startsWith(lv + ',');
  }
  // Ways of activating a level. Brightspace toggles levels, and which events it listens to
  // is not documented, so each method is tried and verified; the first that sticks is remembered.
  // Events are built with the page's own window (Tampermonkey's sandbox window is rejected as a view).
  function pageWin(el) { return (el.ownerDocument && el.ownerDocument.defaultView) || W; }
  function pointerSeq(el, withClick) {
    const pw = pageWin(el);
    const r = el.getBoundingClientRect();
    const base = { bubbles: true, composed: true, cancelable: true, button: 0, buttons: 1,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    const mk = (Ctor, type, extra) => {
      const o = Object.assign({}, base, extra || {});
      try { return new Ctor(type, Object.assign({ view: pw }, o)); } catch (e) { return new Ctor(type, o); }
    };
    const PE = typeof pw.PointerEvent === 'function' ? pw.PointerEvent : pw.MouseEvent;
    const ptr = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(mk(PE, 'pointerdown', ptr));
    el.dispatchEvent(mk(pw.MouseEvent, 'mousedown'));
    el.dispatchEvent(mk(PE, 'pointerup', Object.assign({ buttons: 0 }, ptr)));
    el.dispatchEvent(mk(pw.MouseEvent, 'mouseup', { buttons: 0 }));
    if (withClick) el.dispatchEvent(mk(pw.MouseEvent, 'click', { buttons: 0 }));
  }
  function keyPress(el, key) {
    const pw = pageWin(el);
    el.focus();
    const code = key === ' ' ? 'Space' : key;
    const o = { key, code, keyCode: key === ' ' ? 32 : 13, which: key === ' ' ? 32 : 13, bubbles: true, composed: true, cancelable: true };
    for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new pw.KeyboardEvent(t, o));
  }
  const CLICK_MODES = {
    press: el => pointerSeq(el, false),
    enter: el => keyPress(el, 'Enter'),
    space: el => keyPress(el, ' '),
    pressclick: el => pointerSeq(el, true),
    click: el => el.click()
  };
  async function pickRubricLevel(criterion, level) {
    const lv = norm(level);
    const get = () => {
      const crit = findCriterion(criterion);
      if (!crit) return {};
      return { crit, lvl: levelEls(crit.el.shadowRoot).find(el => norm(levelName(el)) === lv) };
    };
    let { crit, lvl } = get();
    if (!crit) return { ok: false, why: 'criterion not on page' };
    if (!lvl) return { ok: false, why: 'level not found (' + levelEls(crit.el.shadowRoot).map(levelName).join(' / ') + ')' };
    if (isSelected(crit, lvl, lv)) return { ok: true, why: 'already selected' };
    const remembered = GM_getValue('dg_clickmode', null);
    const order = [remembered].concat(Object.keys(CLICK_MODES)).filter((m, i, arr) => m && CLICK_MODES[m] && arr.indexOf(m) === i);
    const tried = [];
    for (const mode of order) {
      ({ crit, lvl } = get());
      if (!crit || !lvl) break;
      if (isSelected(crit, lvl, lv)) return { ok: true, why: `via ${tried[tried.length - 1] || mode}` };
      lvl.scrollIntoView({ block: 'center' });
      await sleep(150);
      try { CLICK_MODES[mode](lvl); } catch (e) { tried.push(mode + ' (error: ' + e.message + ')'); continue; }
      let stuck = false;
      for (let i = 0; i < 6; i++) {
        await sleep(250);
        ({ crit, lvl } = get());
        if (crit && lvl && isSelected(crit, lvl, lv)) { stuck = true; break; }
      }
      if (stuck) {
        await sleep(900);                       // make sure it was not cleared right after
        ({ crit, lvl } = get());
        if (crit && lvl && isSelected(crit, lvl, lv)) {
          GM_setValue('dg_clickmode', mode);
          return { ok: true, why: `via ${mode}` };
        }
        tried.push(mode + ' (selected then cleared)');
      } else tried.push(mode);
    }
    return { ok: false, why: 'Brightspace did not keep it; tried ' + tried.join(', ') };
  }
  function rubricSnapshot() {
    return rubricCriteria().map(c => `${c.name}: ${selectedLevelText(c.el) || '?'}`);
  }
  async function fillRubricComment(criterion, text) {
    const crit = findCriterion(criterion);
    if (!crit) return false;
    const fbHost = deepAll(crit.el.shadowRoot, el => el.tagName === 'D2L-RUBRIC-FEEDBACK')[0] || crit.el;
    const findEd = () => deepAll(fbHost, el => (el.tagName === 'TEXTAREA' || el.tagName === 'IFRAME' || el.isContentEditable) && isVis(el))[0];
    let ed = findEd();
    if (!ed) {
      const btn = deepAll(fbHost, el => el.classList && el.classList.contains('add-feedback-button'))[0] ||
        deepAll(fbHost, el => /add feedback/i.test(labelOf(el)))[0];
      if (btn) clickEl(btn);
      for (let i = 0; i < 10 && !ed; i++) { await sleep(300); ed = findEd(); }
    }
    if (!ed) return false;
    return writeEditable(ed, text);
  }
  function rubricOutline() {
    const out = [];
    for (const c of rubricCriteria()) {
      out.push(`Criterion: ${c.name}`);
      for (const l of levelEls(c.el.shadowRoot)) out.push(`  ${levelText(l)}`);
    }
    return out;
  }

  function rubricLines() {
    const all = deepLines(document.body, true);
    const start = all.findIndex(l => /^Rubrics?$/i.test(l) || /Overall Score/i.test(l));
    const fb = all.findIndex(l => /^Overall Feedback$/i.test(l));
    const s = start >= 0 ? Math.max(0, start - 60) : 0;
    const e = fb > s ? fb : Math.min(all.length, s + 200);
    const posts = new Set(getPostsLines());
    return all.slice(s, e).filter(l => !posts.has(l));
  }

  /* ------------------------------------------------------------------ */
  /* Due dates                                                            */
  /* ------------------------------------------------------------------ */
  function dueKey(topic) { return K.due + norm(topic || 'unknown'); }
  function getDue(topic) {
    const v = GM_getValue(dueKey(topic), null) || {};
    const initial = v.initial ? new Date(v.initial).getTime() : null;
    let replies = v.replies ? new Date(v.replies).getTime() : null;
    if (initial && !replies) replies = initial + 3 * 864e5;
    return { initial, replies, raw: v };
  }
  // Timeliness criterion, set by the script from the initial post time.
  // On time: before Friday 6:00 AM. One day late: Friday 6:00 AM to Saturday 6:00 AM. After that, or no initial post: zero level.
  const TL_DEFAULT = {
    criterion: 'Timeliness', onTime: 'Meets Expectations', oneDay: 'Partially Meets Expectations', late: 'Does Not Meet Expectations',
    onTimeFb: 'Your posts for this discussion were submitted on time.',
    oneDayFb: 'Your initial post for this discussion was submitted one day late, so partial credit was awarded for timeliness. Initial posts are due Thursday by 11:59 PM.',
    lateFb: 'Your initial post for this discussion was submitted two or more days late or was not found, so no credit was awarded for timeliness. Initial posts are due Thursday by 11:59 PM.'
  };
  const getTL = () => Object.assign({}, TL_DEFAULT, GM_getValue('dg_timeliness4', {}));
  const initialPost = posts => (posts || []).filter(p => !p.isReply && p.time).sort((a, b) => a.time - b.time)[0] || null;
  function timeliness(initTime, dueInitial) {
    if (!initTime) return { key: 'late', text: 'NO INITIAL POST' };
    const d = new Date(dueInitial);
    const fri6 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 6, 0).getTime();
    const sat6 = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 2, 6, 0).getTime();
    if (initTime < fri6) return { key: 'onTime', text: 'ON TIME' };
    if (initTime < sat6) return { key: 'oneDay', text: 'ONE DAY LATE (Friday 6 AM to Saturday 6 AM)' };
    return { key: 'late', text: 'LATE (after Saturday 6 AM)' };
  }

  const fmt = t => t ?new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not set';
  function lateBy(t, due) {
    const h = (t - due) / 36e5;
    return h < 24 ? `${h.toFixed(1)} hours late` : `${(h / 24).toFixed(1)} days late`;
  }

  /* ------------------------------------------------------------------ */
  /* Collect all students                                                 */
  /* ------------------------------------------------------------------ */
  const loadCap = () => GM_getValue(K.cap, null) || { topic: '', course: '', total: 0, items: {}, rubric: [] };
  const saveCap = c => GM_setValue(K.cap, c);
  const sig = c => `${c.idx}|${c.name}`;

  async function waitStable(prevPostsText) {
    let last = null, same = 0;
    const t0 = Date.now();
    await sleep(900);
    while (Date.now() - t0 < 20000) {
      const cur = getPostsLines().join('\n');
      if (cur === last && (cur !== prevPostsText || Date.now() - t0 > 7000 || !cur)) { if (++same >= 1) return cur; }
      else same = 0;
      last = cur;
      await sleep(700);
    }
    return last;
  }

  async function waitForChange(prev, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (!GM_getValue(K.run, false)) return false;
      const c = getContext();
      if (c.idx && sig(c) !== sig(prev)) return true;
      await sleep(600);
    }
    return false;
  }

  // Every control that could move to the next student: Brightspace's iterator items, anything labelled
  // "Next ..." (but not paging), and buttons whose own text is "Next" or "Next Student".
  // Maine's evaluation page uses d2l-button-iterator: an unlabelled <button class="next"> in the header
  // and <button class="next-only"> in the footer's "Next Student" iterator (the word is only in a tooltip).
  const iterHost = el => { const r = el.getRootNode && el.getRootNode(); return r && r.host && /^D2L-BUTTON-ITERATOR$/i.test(r.host.tagName) ? r.host : null; };
  function iteratorNext() {
    return deepAll(document, el => el.tagName === 'BUTTON' && el.classList && (el.classList.contains('next') || el.classList.contains('next-only')) && !!iterHost(el))
      .filter(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.hasAttribute('disabled') && isVis(el))
      .sort((a, b) => (iterHost(b).id === 'consistent-evaluation-footer-next-student' ? 1 : 0) - (iterHost(a).id === 'consistent-evaluation-footer-next-student' ? 1 : 0));
  }
  function findNextAll() {
    const iter = iteratorNext();
    if (iter.length) return iter;
    const textOf = el => deepLines(el, false).join(' ').trim();
    const cands = deepAll(document, el => {
      if (el.closest && el.closest('#mg-panel')) return false;
      const lbl = labelOf(el);
      if (/^D2L-NAVIGATION-ITERATOR-ITEM$/i.test(el.tagName) && /next/i.test(el.getAttribute('type') || '')) return true;
      const btnLike = /^(BUTTON|A|D2L-BUTTON|D2L-BUTTON-ICON|D2L-BUTTON-SUBTLE|D2L-NAVIGATION-ITERATOR-ITEM)$/i.test(el.tagName) || el.getAttribute('role') === 'button';
      if (!btnLike) return false;
      if (/page|file|attachment|document|submission/i.test(lbl)) return false;
      if (/next/i.test(lbl)) return true;
      return /^next( student| learner| user)?\s*[>›]?$/i.test(textOf(el));
    }).filter(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && !el.hasAttribute('disabled'));
    const score = el => (/^D2L-NAVIGATION-ITERATOR-ITEM$/i.test(el.tagName) ? 2 : 0) + (/student|user|learner/i.test(labelOf(el) + ' ' + textOf(el)) ? 1 : 0);
    cands.sort((a, b) => score(b) - score(a));
    return cands.filter(isVis);
  }
  function findNext() { return findNextAll()[0] || null; }
  const describe = el => `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}${iterHost(el) && iterHost(el).id ? ' in #' + iterHost(el).id : ''}${el.getAttribute('type') ? ' type=' + el.getAttribute('type') : ''}${labelOf(el) ? ' "' + labelOf(el).slice(0, 40) + '"' : ''}>`;

  // Close anything left open over the page (a Brightspace dialog, or the file viewer opened by a download)
  // so the Next control can be clicked.
  async function closeOverlays() {
    let closed = false;
    const dialogs = deepAll(document, el => /^D2L-DIALOG/i.test(el.tagName) && (el.hasAttribute('opened') || el.opened));
    for (const d of dialogs) {
      const x = deepAll(d, el => /^(BUTTON|D2L-BUTTON|D2L-BUTTON-ICON)$/i.test(el.tagName) && /^(close|cancel|ok|done)( dialog)?$/i.test((labelOf(el) || deepLines(el, false).join(' ')).trim()))[0];
      if (x) { clickEl(x); closed = true; }
    }
    const viewerClose = deepAll(document, el => /^(BUTTON|D2L-BUTTON|D2L-BUTTON-ICON|D2L-BUTTON-SUBTLE)$/i.test(el.tagName) && isVis(el) &&
      /^(close( (file|document|viewer|preview))?|exit (viewer|preview)|back to (the )?(submission|file) list)$/i.test((labelOf(el) || deepLines(el, false).join(' ')).trim()))[0];
    if (viewerClose) { clickEl(viewerClose); closed = true; }
    try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, composed: true })); } catch (e) { /* ignore */ }
    if (closed) await sleep(1200);
    return closed;
  }

  // Move to the next student. Brightspace can ignore a click while the current student is still
  // loading, so retry a few times and alternate between the controls found.
  let lastNextTried = [];
  async function goNext(ctx) {
    lastNextTried = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      if (!GM_getValue(K.run, false)) return false;
      if (attempt === 0 || attempt === 3) await closeOverlays();
      let cands = [];
      for (let w = 0; w < 10 && !cands.length; w++) { cands = findNextAll(); if (!cands.length) await sleep(500); }
      if (!cands.length) { lastNextTried.push('no Next control found on the page'); continue; }
      const btn = cands[attempt % cands.length];
      lastNextTried.push(describe(btn));
      try { btn.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ }
      if (attempt % 2) { try { pointerSeq(btn, true); } catch (e) { clickEl(btn); } } else clickEl(btn);
      if (await waitForChange(ctx, 8000)) return true;
      status(`Moving to the next student (try ${attempt + 2} of 6)...`);
    }
    return false;
  }

  function clickEl(el) {
    const inner = el.shadowRoot && el.shadowRoot.querySelector('button, [role="button"], a');
    (inner || el).click();
  }

  // Waits until the student's posts or submissions are on the page. An empty result is only accepted
  // when Brightspace says so ("No assessable posts.", "Post: 0 threads"); otherwise the capture is flagged.
  async function waitForEvidence(mode, maxMs) {
    const t0 = Date.now();
    let lines = [];
    while (Date.now() - t0 < (maxMs || 15000)) {
      lines = getPostsLines();
      const page = deepLines(document.body, false).join(' ');
      if (mode === 'assignment') {
        if (parseSubmissions(lines).length) return { lines, failed: false };
        if (/no submissions?\b|not (yet )?submitted|has not submitted/i.test(page)) return { lines, failed: false };
      } else {
        if (parsePosts(lines).length) return { lines, failed: false };
        if (/no assessable posts/i.test(page) || lines.some(l => /^posts?\s*:\s*0\b/i.test(l))) return { lines, failed: false };
      }
      await sleep(700);
    }
    return { lines, failed: true };
  }

  let running = false;
  async function collectRun() {
    if (running) return;
    const ctx0 = getContext();
    if (ctx0.looksLikeDiscussion) { status('This looks like a discussion. The Maine grader is for assignments only.'); GM_setValue(K.run, false); return; }
    if (!ctx0.idx) { status('Could not find "User x of y" on this page. Open the first student from Assess Topic first.'); return; }
    running = true;
    GM_setValue(K.run, true);
    let finished = false;
    let prevPosts = '';
    try {
      const cap = loadCap();
      if (cap.topic && norm(cap.topic) !== norm(ctx0.topic)) { cap.items = {}; cap.rubric = []; }
      cap.topic = ctx0.topic; cap.course = ctx0.course;
      while (GM_getValue(K.run, false)) {
        prevPosts = await waitStable(prevPosts);
        const ctx = getContext();
        if (!ctx.idx) { status('Lost track of "User x of y". Stopped.'); break; }
        const ev = await waitForEvidence(ctx.mode, 15000);
        const lines = ev.lines;
        if (ctx.mode === 'assignment') {
          const subs = parseSubmissions(lines);
          cap.items[ctx.idx] = { idx: ctx.idx, name: ctx.name || `(name not found, user ${ctx.idx})`, submissions: subs };
          if (subs.length && GM_getValue('dg_dlfiles', true)) {
            status(`Captured ${ctx.idx} of ${ctx.total}: ${ctx.name}. Gathering files...`);
            const r = await fetchStudentFiles(ctx.name);
            zipBuffer[ctx.idx] = { name: ctx.name, files: r.got };
            cap.items[ctx.idx].filesInZip = r.got.map(f => `${safeName(ctx.name)} - ${safeName(f.fname)}`);
            cap.items[ctx.idx].filesHow = r.how;
          }
        } else {
          const summary = lines.find(l => /^posts?\s*:/i.test(l)) || '';
          cap.items[ctx.idx] = { idx: ctx.idx, name: ctx.name || `(name not found, user ${ctx.idx})`, summary, posts: parsePosts(lines) };
        }
        cap.items[ctx.idx].captureFailed = ev.failed;
        cap.mode = ctx.mode;
        if (!cap.rubricNames || !cap.rubricNames.length) cap.rubricNames = rubricCriteria().map(c => c.name);
        cap.total = ctx.total;
        if (!cap.rubric || !cap.rubric.length) { const ro = rubricOutline(); cap.rubric = ro.length ? ro : rubricLines(); }
        saveCap(cap);
        status(`Captured ${ctx.idx} of ${ctx.total}: ${ctx.name}`);
        if (ctx.idx >= ctx.total) { finished = true; break; }
        await sleep(800);
        let moved = await goNext(ctx);
        if (!moved) {
          status(`Captured ${ctx.idx} of ${ctx.total}. Could not move on by itself: click the Next arrow and capture will continue, or click Stop to download what has been captured so far.\nTried: ${[...new Set(lastNextTried)].join(', ') || 'nothing'}`);
          moved = await waitForChange(ctx, 300000);
          if (!moved) break;
        }
      }
    } finally {
      GM_setValue(K.run, false);
      running = false;
    }
    const capNow = loadCap();
    if (!finished && Object.keys(capNow.items || {}).length) {
      const n = Object.keys(capNow.items).length;
      if (capNow.mode === 'assignment' && GM_getValue('dg_dlfiles', true)) await downloadZip(capNow);
      else downloadDoc();
      status(`Stopped after ${n} of ${capNow.total} students. Downloaded the export for the students captured so far. To finish, open the next student and click Collect All again; students already captured are kept.\n` + (statusEl ? statusEl.textContent : ''));
    }
    if (finished) {
      const cap = loadCap();
      const failed = Object.values(cap.items).filter(it => it.captureFailed).map(it => it.name);
      if (cap.mode === 'assignment' && GM_getValue('dg_dlfiles', true)) { await downloadZip(cap); }
      else { downloadDoc(); status('Done. Document downloaded.'); }
      if (failed.length) status(statusEl.textContent + `\nDid not load, marked CAPTURE FAILED in the export: ${failed.join(', ')}. Use Collect This Student for each.`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Build the document for Claude                                        */
  /* ------------------------------------------------------------------ */
  function buildAssignmentDoc(cap) {
    const due = getDue(cap.topic);
    const idxs = Object.keys(cap.items).map(Number).sort((a, b) => a - b);
    const crit = (cap.rubricNames && cap.rubricNames.length) ? cap.rubricNames : ['Exact criterion name from the rubric'];
    const L = [];
    L.push(`# Assignment export: ${cap.topic}`);
    L.push(`Course: ${cap.course}`);
    L.push(cap.single ? 'Single student export' : `Students captured: ${idxs.length} of ${cap.total}`);
    const notCap = [];
    for (let i = 1; !cap.single && i <= cap.total; i++) if (!cap.items[i]) notCap.push(i);
    if (notCap.length) L.push(`Not captured: users ${notCap.join(', ')}`);
    L.push(`Exported: ${new Date().toLocaleString()}`);
    L.push('');
    L.push('## Rubric text as shown on the evaluation page');
    L.push('```');
    L.push(...(cap.rubric || []));
    L.push('```');
    L.push('');
    L.push('## Files');
    L.push(cap.single ? 'This is a single student export. The student\'s files are in the same zip as this document, or in a separate Brightspace zip whose name includes the student. There are no other students to wait for.' : 'Each student\'s files are in a zip whose name includes the student, either inside the same zip as this document or downloaded separately by Brightspace. Open each student\'s zip to grade their files.');
    L.push('The assignment directions are not part of this export. If they are not attached, grade from the rubric alone and say so.');
    L.push('');
    L.push('## Instructions for Claude');
    L.push('Grade every student marked SUBMITTED using the rubric above and their files. Leave students marked NO SUBMISSION out of the JSON.');
    L.push('Choose a rubric level for each criterion. Do not write criterion comments.');
    L.push('In "missed", explain why the student lost points, covering only the criteria where they did not get the top level. Write to the student in second person ("You", "Your"), in plain text with no greeting, no signature and no point totals. Give the specific reason for each, for example "Your reflection only covers Project 2, so it does not address the whole course." Leave criteria at the top level out entirely. If the student earned the top level on every criterion, set "missed" to an empty string; my script then writes an excellent work note instead.');
    L.push('My script builds the overall feedback from "missed": the first name, your text, a line asking the student to review the rubric, and the signature. With full marks it writes the first name, an excellent work note and the signature.');
    L.push('Return one JSON object and nothing else, in this shape:');
    L.push('```json');
    L.push(JSON.stringify({
      topic: cap.topic,
      students: [{
        name: 'Exact student name as written in this document',
        criteria: crit.map(c => ({ criterion: c, level: 'Exact level name from the rubric' })),
        missed: 'Your confidence interval ... Your reflection only covers Project 2, so ...'
      }]
    }, null, 2));
    L.push('```');
    L.push('');
    for (const i of idxs) {
      const s = cap.items[i];
      const subs = s.submissions || [];
      const first = firstSubmissionTime(subs);
      L.push('---');
      L.push(`## Student ${i} of ${cap.total}: ${s.name}`);
      if (s.captureFailed) { L.push('CAPTURE FAILED: this student\'s submission did not load during the export. Do not grade this student; I will collect them again.', ''); continue; }
      if (!subs.length) { L.push('Status: NO SUBMISSION', ''); continue; }
      let st = 'SUBMITTED';
      if (due.initial && first) st += first <= due.initial ? ', ON TIME' : `, LATE (${lateBy(first, due.initial)})`;
      L.push(`Status: ${st}`);
      if (!cap.single && s.filesHow) L.push(`Files: ${s.filesInZip && s.filesInZip.length ? 'in this zip as ' + s.filesInZip.join('; ') : (s.filesHow === 'brightspace' ? 'separate Brightspace zip named with this student' : 'not downloaded')}`);
      for (const sub of subs) {
        const flag = due.initial && sub.time ? (sub.time <= due.initial ? 'on time' : 'late') : '';
        L.push(`### ${sub.label}: ${sub.dateText}${flag ? ' (' + flag + ')' : ''}`);
        for (const f of sub.files) L.push(`File: ${f.name} (${f.type}, ${f.size})`);
        if (sub.text) { L.push('Text submitted:'); L.push(sub.text); }
        L.push('');
      }
    }
    return L.join('\n');
  }

  function buildDoc() { return buildDocFrom(loadCap()); }
  function buildDocFrom(cap) {
    if (cap.mode === 'assignment') return buildAssignmentDoc(cap);
    const due = getDue(cap.topic);
    const idxs = Object.keys(cap.items).map(Number).sort((a, b) => a - b);
    const L = [];
    L.push(`# Discussion export: ${cap.topic}`);
    L.push(`Course: ${cap.course}`);
    L.push(`Initial post due: ${fmt(due.initial)}`);
    L.push(`Replies due: ${fmt(due.replies)}`);
    L.push(cap.single ? 'Single student export' : `Students captured: ${idxs.length} of ${cap.total}`);
    const missing = [];
    for (let i = 1; !cap.single && i <= cap.total; i++) if (!cap.items[i]) missing.push(i);
    if (missing.length) L.push(`Not captured: users ${missing.join(', ')}`);
    L.push(`Exported: ${new Date().toLocaleString()}`);
    L.push('');
    L.push('## Rubric text as shown on the evaluation page');
    L.push('```');
    L.push(...(cap.rubric || []));
    L.push('```');
    L.push('');
    L.push('## Instructions for Claude');
    L.push('Grade each student below with the rubric. Return one JSON object and nothing else, in this shape:');
    L.push('```json');
    L.push(JSON.stringify({
      topic: cap.topic,
      students: [{
        name: 'Exact student name as written in this document',
        criteria: [
          { criterion: 'Comprehension', level: 'Meets Expectations', feedback: 'One to three sentences on this criterion only.' },
          { criterion: 'Engagement', level: 'Exceeds Expectations', feedback: '...' },
          { criterion: 'Clear Communication', level: 'Exceeds Expectations', feedback: '...' }
        ],
        overallLevel: null,
        grade: 25,
        paper: paperOn(cap.topic) ? 'Leave as null unless the Paper line below says NOT IDENTIFIED; then use one of: ' + PAPERS.map(x => x.name).join(', ') : undefined,
        feedback: '<p>First name,</p><p>Feedback in HTML paragraphs.</p><p>' + SIGNATURE + '</p>'
      }]
    }, null, 2));
    L.push('```');
    if (paperOn(cap.topic)) L.push('Do NOT write a comment about which paper the student chose: the script adds the matching paper comment right after the greeting.');
    L.push(`Do NOT include the "${getTL().criterion}" criterion in the JSON: the script sets it automatically from the initial post time. Use null for grade to let the rubric calculate it.`);
    L.push('');
    for (const i of idxs) {
      const s = cap.items[i];
      const threads = s.posts.filter(p => !p.isReply).sort((a, b) => a.time - b.time);
      const replies = s.posts.filter(p => p.isReply);
      const init = threads[0];
      const tlc = getTL();
      L.push('---');
      L.push(`## Student ${i} of ${cap.total}: ${s.name}`);
      if (s.captureFailed) { L.push('CAPTURE FAILED: this student\'s posts did not load during the export. Do not grade this student; I will collect them again.', ''); continue; }
      if (s.summary) L.push(`Summary: ${s.summary}`);
      if (due.initial) {
        const tl = timeliness(init && init.time, due.initial);
        L.push(`Initial post: ${tl.text}${init ? ` (posted ${fmt(init.time)})` : ''}. Script will set ${tlc.criterion}: ${tlc[tl.key]}`);
      } else if (!init) L.push('Initial post: NONE FOUND');
      const lateR = due.replies ? replies.filter(p => p.time > due.replies).length : 0;
      L.push(`Replies: ${replies.length} (${replies.length - lateR} on time, ${lateR} late)`);
      if (paperOn(cap.topic)) { const pp = detectPaper(s.posts); L.push(`Paper: ${pp ? pp.name : 'NOT IDENTIFIED (set "paper" in the JSON for this student)'}`); }
      L.push('');
      s.posts.forEach((p, k) => {
        let tag = p.isReply ? 'Reply' : (p === init ? 'Initial post' : 'Additional thread');
        const d = p.isReply ? due.replies : due.initial;
        if (d && p.time) tag += p.time <= d ? ', ON TIME' : `, LATE (${lateBy(p.time, d)})`;
        L.push(`### Post ${k + 1} [${tag}] ${p.title}${p.repliedTo ? ' (' + p.repliedTo + ')' : ''}`);
        L.push(p.dateText);
        L.push('');
        L.push(p.body || '(no text captured)');
        L.push('');
      });
      if (!s.posts.length) L.push('(No posts captured for this student.)', '');
    }
    return L.join('\n');
  }

  // Minimal zip writer (stored, no compression): no outside library needed.
  const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  async function makeZip(entries, onProgress) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    for (let ix = 0; ix < entries.length; ix++) {
      const e = entries[ix];
      if (onProgress) onProgress(ix + 1, entries.length, e.name);
      await sleep(0);
      const nameBytes = enc.encode(e.name);
      let data;
      if (typeof e.data === 'string') data = enc.encode(e.data);
      else data = await new Promise((resolve, reject) => {     // FileReader works for blobs from either the page or the sandbox
        const fr = new FileReader();
        fr.onload = () => resolve(new Uint8Array(fr.result));
        fr.onerror = () => reject(fr.error || new Error('could not read ' + e.name));
        fr.readAsArrayBuffer(e.data);
      });
      const crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nameBytes.length, true); lh.setUint16(28, 0, true);
      parts.push(lh.buffer, nameBytes, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nameBytes.length, true);
      ch.setUint32(42, offset, true);
      central.push(ch.buffer, nameBytes);
      offset += 30 + nameBytes.length + data.length;
    }
    const cdSize = central.reduce((n, b) => n + b.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
  }

  async function downloadZip(cap) {
    try { await downloadZipInner(cap); }
    catch (err) {
      console.error('[Brightspace Grader] zip', err);
      try { downloadDoc(); } catch (e) { /* ignore */ }
      status('Could not build the zip: ' + (err && err.message ? err.message : err) + '\nThe document was downloaded on its own. Copy this message to Claude.');
    }
  }
  async function downloadZipInner(cap) {
    status('Building the zip...');
    const base = safeName(cap.topic || 'assignment');
    const entries = [{ name: `${base} submissions.md`, data: buildDocFrom(cap) }];
    const used = new Set();
    for (const idx of Object.keys(zipBuffer).sort((a, b) => a - b)) {
      const entry = zipBuffer[idx];
      for (const f of entry.files) {
        let name = norm(f.fname).includes(norm(entry.name)) ? safeName(f.fname) : `${safeName(entry.name)} - ${safeName(f.fname)}`;
        for (let n = 2; used.has(name.toLowerCase()); n++) name = name.replace(/(\.[a-z0-9]{2,5})?$/i, m => ` (${n})${m}`);
        used.add(name.toLowerCase());
        entries.push({ name, data: f.blob });
      }
    }
    const count = entries.length - 1;
    try {
      const zipBlob = await makeZip(entries, (i, n, name) => status(`Building the zip: adding ${i} of ${n} (${name})`));
      status(`Saving the zip (${(zipBlob.size / 1048576).toFixed(1)} MB)...`);
      saveBlob(zipBlob, `${base} submissions.zip`);
    } catch (err) {
      downloadDoc();
      status('Could not build the zip (' + (err && err.message ? err.message : err) + '), so only the document was downloaded.');
      return;
    }
    const withSubs = Object.values(cap.items).filter(it => (it.submissions || []).length && !it.captureFailed);
    const bySpace = withSubs.filter(it => it.filesHow === 'brightspace').map(it => it.name);
    const none = withSubs.filter(it => it.filesHow === 'none').map(it => it.name);
    let msg = `Done. Zip downloaded with the document and ${count} student file zip(s) inside.`;
    if (bySpace.length) msg += `\nBrightspace saved its own zip separately for: ${bySpace.join(', ')}. To make one zip, select those zips in your Downloads folder and drag them onto this panel.`;
    if (none.length) msg += `\nNo "Download all files" button for: ${none.join(', ')}. Use Collect This Student for them.`;
    status(msg);
  }

  // Combine student zips/files dropped on the panel with the current export into one zip.
  async function combineDropped(files) {
    const cap = loadCap();
    if (!files.length) return;
    if (!Object.keys(cap.items || {}).length) { status('Run Collect All first, then drop the downloaded files here to combine them.'); return; }
    try {
      status(`Combining ${files.length} file(s) with the export...`);
      const base = safeName(cap.topic || 'assignment');
      const entries = [{ name: `${base} submissions.md`, data: buildDocFrom(cap) }];
      const used = new Set();
      for (const f of files) {
        let name = safeName(f.name);
        for (let n = 2; used.has(name.toLowerCase()); n++) name = name.replace(/(\.[a-z0-9]{2,5})?$/i, m => ` (${n})${m}`);
        used.add(name.toLowerCase());
        entries.push({ name, data: f });
      }
      const zipBlob = await makeZip(entries, (i, n, nm) => status(`Combining: adding ${i} of ${n} (${nm})`));
      saveBlob(zipBlob, `${base} submissions.zip`);
      status(`Done. "${base} submissions.zip" has the export and ${files.length} downloaded file(s).`);
    } catch (err) {
      status('Could not combine the files: ' + (err && err.message ? err.message : err));
    }
  }

  async function collectOne() {
    if (running) return;
    const ctx = getContext();
    if (ctx.looksLikeDiscussion) { status('This looks like a discussion. The Maine grader is for assignments only.'); return; }
    if (!ctx.idx || !ctx.name) { status('Open a student first.'); return; }
    running = true;
    try {
      status(`Collecting ${ctx.name}...`);
      await waitStable('');
      const cap = loadCap();
      if (cap.topic && norm(cap.topic) !== norm(ctx.topic)) { cap.items = {}; cap.rubric = []; cap.rubricNames = []; }
      cap.topic = ctx.topic; cap.course = ctx.course; cap.mode = ctx.mode; cap.total = ctx.total;
      await ensureRubricOpen();
      if (!cap.rubric || !cap.rubric.length) { const ro = rubricOutline(); cap.rubric = ro.length ? ro : rubricLines(); }
      if (!cap.rubricNames || !cap.rubricNames.length) cap.rubricNames = rubricCriteria().map(c => c.name);
      const ev = await waitForEvidence(ctx.mode, 15000);
      const lines = ev.lines;
      let item, fileMsg = '', got = [];
      if (ctx.mode === 'assignment') {
        const subs = parseSubmissions(lines);
        item = { idx: ctx.idx, name: ctx.name, submissions: subs };
        if (subs.length && !ev.failed) {
          status(`Collecting ${ctx.name}: gathering files...`);
          const r = await fetchStudentFiles(ctx.name);
          got = r.got;
          item.filesHow = r.how;
          item.filesInZip = got.map(f => norm(f.fname).includes(norm(ctx.name)) ? safeName(f.fname) : `${safeName(ctx.name)} - ${safeName(f.fname)}`);
        } else if (!subs.length) fileMsg = 'No submission found on this page. Is the file viewer open? Close it to get back to the submission list, then click Collect This Student again.';
      } else {
        item = { idx: ctx.idx, name: ctx.name, summary: lines.find(l => /^posts?\s*:/i.test(l)) || '', posts: parsePosts(lines) };
      }
      item.captureFailed = ev.failed;
      cap.items[ctx.idx] = item;
      saveCap(cap);
      if (ev.failed) { status(`${ctx.name}: the posts or submission did not load, so nothing was exported. Wait for the page to finish loading and click Collect This Student again.`); return; }
      const one = Object.assign({}, cap, { items: { [ctx.idx]: item }, single: true });
      const base = `${safeName(cap.topic)} ${safeName(ctx.name)}`;
      const doc = buildAssignmentDoc(one);
      if (got.length) {
        const entries = [{ name: `${base} submission.md`, data: doc }].concat(got.map((f, k) => ({ name: item.filesInZip[k], data: f.blob })));
        const zipBlob = await makeZip(entries, (i, n, nm) => status(`Building the zip: adding ${i} of ${n} (${nm})`));
        saveBlob(zipBlob, `${base} submission.zip`);
        status(`Collected ${ctx.name}. Downloaded "${base} submission.zip" with the export (.md) and the student's files inside. Give that one zip to Claude.`);
      } else {
        download(`${base} submission.md`, doc);
        if (item.filesHow === 'brightspace') fileMsg = 'Brightspace saved the student\'s files as its own zip, so there are two downloads: the .md export and that zip. If your browser asks whether to allow multiple downloads, choose Allow. Give Claude both files.';
        else if (item.filesHow === 'none') fileMsg = 'there is no "Download all files" button on this page, so only the .md export was downloaded.';
        status(`Collected ${ctx.name}. Downloaded "${base} submission.md".${fileMsg ? '\n' + fileMsg : ''}`);
      }
    } catch (err) {
      status('ERROR: ' + (err && err.message ? err.message : err));
    } finally { running = false; }
  }

  function downloadDoc() {
    const cap = loadCap();
    if (!Object.keys(cap.items).length) { status('Nothing captured yet.'); return; }
    const name = (cap.topic || 'discussion').replace(/[^\w ]+/g, ' ').replace(/\s+/g, ' ').trim() + (cap.mode === 'assignment' ? ' submissions.md' : ' posts.md');
    download(name, buildDoc());
  }

  /* ------------------------------------------------------------------ */
  /* Fill rubric, grade and feedback from JSON                            */
  /* ------------------------------------------------------------------ */
  function findRecord(data, name) {
    const list = (data && data.students) || [];
    const n = norm(name);
    let r = list.find(s => norm(s.name) === n);
    if (r) return r;
    const parts = n.split(' ');
    const first = parts[0], last = parts[parts.length - 1];
    r = list.find(s => { const x = norm(s.name).replace(',', ''); return x.includes(first) && x.includes(last); });
    return r || null;
  }

  function clickables(root) {
    return deepAll(root, el => {
      const r = (el.getAttribute('role') || '').toLowerCase();
      const ok = ['radio', 'button', 'gridcell', 'option', 'menuitemradio', 'cell', 'tab'].includes(r) ||
        /^(BUTTON|TD)$/.test(el.tagName) || (el.tagName === 'INPUT' && el.type === 'radio') ||
        (el.tagName.includes('-') && /CELL|LEVEL|SEGMENT/.test(el.tagName));
      return ok && isVis(el);
    });
  }
  const candText = el => norm(labelOf(el) + ' ' + deepLines(el, false).join(' ').slice(0, 400));

  // The block of the page that belongs to one criterion: widen from its label until another
  // criterion name (or the overall section) would be included.
  function criterionRegions(criterion, others) {
    const c = norm(criterion);
    const otherN = (others || []).map(norm).filter(o => o && o !== c);
    const anchors = deepAll(document, el => {
      const t = norm(directText(el)) || norm(labelOf(el));
      return t && (t === c || (t.startsWith(c) && t.length < c.length + 40));
    });
    const regions = [];
    for (const a of anchors) {
      let n = a, best = null;
      for (let k = 0; k < 16; k++) {
        n = parentOf(n);
        if (!n || n === document.body || n === document.documentElement) break;
        const text = norm(deepLines(n, false).join(' '));
        if (/overall score|overall feedback|overall grade/.test(text)) break;
        if (otherN.some(o => text.includes(o))) break;
        best = n;
      }
      if (best && !regions.includes(best)) regions.push(best);
    }
    return regions;
  }

  async function selectLevel(criterion, level, isOverall, others) {
    const c = norm(criterion), lv = norm(level);
    const matchLevel = el => { const t = candText(el); return t === lv || norm(labelOf(el)).includes(lv) || t.startsWith(lv); };
    if (!isOverall) {
      // A: one control that names both the criterion and the level (typical aria-label).
      const both = clickables(document).filter(el => { const t = candText(el); return t.includes(c) && t.includes(lv); });
      if (both.length) { both.sort((a, b) => candText(a).length - candText(b).length); clickEl(both[0]); return true; }
      // B: inside this criterion's own block only.
      for (const r of criterionRegions(criterion, others)) {
        const hits = clickables(r).filter(matchLevel);
        if (hits.length) { hits.sort((x, y) => candText(x).length - candText(y).length); clickEl(hits[0]); return true; }
      }
      return false;
    }
    // Overall Score bar.
    for (const a of findAnchors(criterion)) {
      let n = a;
      for (let k = 0; k < 10 && n; k++) {
        n = parentOf(n);
        if (!n) break;
        const hits = clickables(n).filter(matchLevel);
        if (hits.length) { hits.sort((x, y) => candText(x).length - candText(y).length); clickEl(hits[0]); return true; }
      }
    }
    return false;
  }

  const stripHtml = h => String(h).replace(/<\/p>\s*<p[^>]*>/gi, '\n\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();

  function writeEditable(target, html) {
    if (target.tagName === 'TEXTAREA') { setNativeValue(target, stripHtml(html)); return true; }
    if (target.tagName === 'IFRAME') {
      try {
        const d = target.contentDocument;
        d.body.focus();
        d.execCommand('selectAll', false, null);
        if (!d.execCommand('insertHTML', false, html)) d.body.innerHTML = html;
        d.body.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      } catch (e) { return false; }
    }
    target.focus();
    const root = target.getRootNode();
    const sel = (root.getSelection && root.getSelection()) || document.getSelection();
    const range = document.createRange();
    range.selectNodeContents(target);
    sel.removeAllRanges();
    sel.addRange(range);
    const before = target.innerHTML;
    document.execCommand('insertHTML', false, html);
    if (target.innerHTML === before) target.innerHTML = html;
    target.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
    target.blur();
    target.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    return true;
  }

  // Criterion comment box. Opens "Add Feedback" first if the box is collapsed.
  async function fillCriterionFeedback(criterion, html, others) {
    const findEd = r => deepAll(r, el => (el.tagName === 'TEXTAREA' || el.tagName === 'IFRAME' || el.isContentEditable) && isVis(el))[0];
    for (let attempt = 0; attempt < 3; attempt++) {
      const regions = criterionRegions(criterion, others);
      for (const r of regions) {
        const ed = findEd(r);
        if (ed) return writeEditable(ed, html);
      }
      let opened = false;
      for (const r of regions) {
        const btn = deepAll(r, el => (/^(BUTTON|A|D2L-BUTTON|D2L-BUTTON-SUBTLE|D2L-BUTTON-ICON)$/i.test(el.tagName) || el.getAttribute('role') === 'button') && isVis(el))
          .find(el => /feedback|comment/i.test(labelOf(el) + ' ' + deepLines(el, false).join(' ')));
        if (btn) { clickEl(btn); opened = true; break; }
      }
      if (!opened && attempt > 0) return false;
      await sleep(700);
    }
    return false;
  }

  function setNativeValue(input, v) {
    const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    input.focus();
    setter.call(input, String(v));
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    input.blur();
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
  }

  function regionFor(label, needInside) {
    for (const a of findAnchors(label)) {
      let n = a;
      for (let k = 0; k < 10 && n; k++) {
        n = parentOf(n);
        if (n && needInside(n)) return n;
      }
    }
    return null;
  }

  function setGrade(v) {
    const pick = n => deepAll(n, el => el.tagName === 'INPUT' && /^(text|number|)$/i.test(el.type || '') && isVis(el))[0];
    const region = regionFor('Overall Grade', n => !!pick(n));
    const input = region && pick(region);
    if (!input) return false;
    setNativeValue(input, v);
    return true;
  }

  async function setFeedback(html) {
    const editorOf = n => deepAll(n, el => el.tagName === 'IFRAME' || el.isContentEditable).filter(isVis)[0];
    const host = deepAll(document, el => el.tagName === 'D2L-HTMLEDITOR' && /overall feedback/i.test(labelOf(el)))[0];
    const region = host || regionFor('Overall Feedback', n => !!editorOf(n));
    const target = region && editorOf(region);
    let ok = false;
    if (target && target.tagName === 'IFRAME') {
      try {
        const d = target.contentDocument;
        d.body.focus();
        d.execCommand('selectAll', false, null);
        ok = d.execCommand('insertHTML', false, html);
      } catch (e) { ok = false; }
    } else if (target) ok = writeEditable(target, html);
    if (!ok) {
      // Fallback through TinyMCE's own insert command (goes through its change tracking, unlike setContent).
      try {
        const tm = W.tinymce;
        let eds = tm && tm.get ? tm.get() || [] : [];
        if (!Array.isArray(eds)) eds = Object.values(eds);
        const ed = (region && eds.find(e => { try { return containsDeep(region, e.getContainer()); } catch (x) { return false; } })) || (eds.length === 1 ? eds[0] : null);
        if (ed) { ed.focus(); ed.execCommand('selectAll'); ed.execCommand('mceInsertContent', false, html); ed.fire('input'); ed.fire('change'); ok = true; }
      } catch (e) { /* ignore */ }
    }
    return ok;
  }

  let filling = false;
  /* ----- assignment helpers ----- */
  const PENALTY = 'I have deducted the 10% late penalty as stated in the syllabus.';
  const MISSING_RE = /I did not find your/i;
  const todayStr = () => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const wroteKey = (topic, name) => `dg_wrote::${norm(topic)}::${norm(name)}`;
  const htmlText = h => { const d = document.createElement('div'); d.innerHTML = h || ''; return (d.textContent || '').replace(/\s+/g, ' ').trim(); };
  function readFeedbackHtml() {
    const host = deepAll(document, el => el.tagName === 'D2L-HTMLEDITOR' && /overall feedback/i.test(labelOf(el)))[0];
    const ifr = host && deepAll(host, el => el.tagName === 'IFRAME')[0];
    try {
      const b = ifr && ifr.contentDocument && ifr.contentDocument.body;
      return b && (b.textContent || '').trim() ? b.innerHTML : '';
    } catch (e) { return ''; }
  }
  function addPenalty(html) {
    if (htmlText(html).includes(PENALTY)) return html;
    let i = html.search(/<p[^>]*>\s*Please review the rubric/i);
    if (i < 0) i = html.search(SIG_RE);
    const j = i > 0 ? html.lastIndexOf('</p>', i) : html.indexOf('</p>');
    return j >= 0 ? html.slice(0, j) + ' ' + PENALTY + html.slice(j) : html + `<p>${PENALTY}</p>`;
  }
  // Keep earlier feedback (such as the missing work note) and add an UPDATED section under it.
  function composeFeedback(existing, body, topic, name) {
    const exText = htmlText(existing);
    if (!exText) return body;
    const w = GM_getValue(wroteKey(topic, name), null);
    if (w && w.kind === 'graded' && norm(w.text) === norm(exText)) return body;   // rerun of this script's own grading
    if (norm(htmlText(body)) === norm(exText)) return body;
    const marker = `UPDATED (${todayStr()})`;
    let base = existing;
    const k = base.indexOf(marker);
    if (k >= 0) { const ps = base.lastIndexOf('<p', k); base = base.slice(0, ps >= 0 ? ps : k); }   // rerun on the same day
    return base + `<p><strong>${marker}</strong></p>` + body;
  }
  function gradeInput() {
    const pick = n => deepAll(n, el => el.tagName === 'INPUT' && /^(text|number|)$/i.test(el.type || '') && isVis(el))[0];
    const region = regionFor('Overall Grade', n => !!pick(n));
    return region && pick(region);
  }
  // Waits until the Overall Grade has a value that stops changing (the rubric updates it after a delay).
  async function settledGrade(maxMs) {
    let last = null, same = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < (maxMs || 12000)) {
      const inp = gradeInput();
      const v = inp ? parseFloat(inp.value) : NaN;
      if (!isNaN(v) && v === last) { if (++same >= 2) return { inp, v }; } else same = 0;
      last = isNaN(v) ? null : v;
      await sleep(700);
    }
    const inp = gradeInput();
    return { inp, v: inp ? parseFloat(inp.value) : NaN };
  }
  // Brightspace asks to confirm a grade that differs from the rubric total; answer Yes to our own change.
  async function confirmOverride() {
    for (let i = 0; i < 6; i++) {
      await sleep(400);
      const dlg = deepAll(document, el => el.tagName === 'D2L-DIALOG-CONFIRM' && el.id === 'overriddenGradeDialogId' && (el.hasAttribute('opened') || el.opened))[0];
      if (dlg) {
        const yes = deepAll(dlg, el => el.tagName === 'D2L-BUTTON' && /^yes$/i.test((el.textContent || '').trim()))[0];
        if (yes) { clickEl(yes); return true; }
      }
    }
    return false;
  }
  async function applyPenalty(topic, name) {
    const { inp, v: cur } = await settledGrade(12000);
    if (!inp) return 'MISSED  Late penalty: could not find the Overall Grade box, apply 10% by hand';
    if (isNaN(cur)) return 'MISSED  Late penalty: Overall Grade is empty, apply 10% by hand';
    const key = `dg_pen::${norm(topic)}::${norm(name)}`;
    const prev = GM_getValue(key, null);
    if (prev && Math.abs(prev.adj - cur) < 0.005) return `OK  Late penalty already applied (${prev.base} to ${prev.adj})`;
    const adj = Math.round(cur * 0.9 * 100) / 100;
    setNativeValue(inp, adj);
    await confirmOverride();
    await sleep(800);
    const after = parseFloat((gradeInput() || {}).value);
    if (Math.abs(after - adj) > 0.005) return `MISSED  Late penalty: set ${adj} but the box shows ${isNaN(after) ? 'nothing' : after}; enter ${adj} by hand`;
    GM_setValue(key, { base: cur, adj });
    return `OK  Late penalty: Overall Grade ${cur} to ${adj}`;
  }

  async function fillAssignment(ctx) {
    const rep = [`Filling ${ctx.name} (assignment, script v${typeof GM_info !== 'undefined' && GM_info.script ? GM_info.script.version : '?'})`];
    const stillHere = () => { const c = getContext(); return c.idx === ctx.idx && norm(c.name) === norm(ctx.name); };
    filling = true;
    status(`Filling ${ctx.name}...`);
    try {
      const subs = parseSubmissions(getPostsLines());
      if (!subs.length) { rep.push('No submission found on this page. Is the file viewer open? Close it to get back to the submission list, then click Fill This Student again. If the student really did not submit, nothing needs to be done; nothing was written.'); return; }

      const data = GM_getValue(K.json, null);
      if (!data) throw new Error('Load the JSON file first.');
      const rec = findRecord(data, ctx.name);
      if (!rec) throw new Error(`No JSON entry for "${ctx.name}".`);

      const onPage = (await ensureRubricOpen()).map(c => c.name);
      if (!onPage.length) rep.push('Could not find the rubric on this page. Expand it and try again.');
      const bad = (rec.criteria || []).map(c => c.criterion).filter(n => !onPage.some(x => norm(x) === norm(n)));
      if (onPage.length && bad.length) rep.push(`JSON criteria not on this rubric: ${bad.join(', ')}`, `This rubric has: ${onPage.join(', ')}`);
      for (const name of onPage) {
        const c = (rec.criteria || []).find(x => norm(x.criterion) === norm(name));
        if (!c) { rep.push(`SKIPPED ${name}: not in the JSON`); continue; }
        const r = await pickRubricLevel(c.criterion, c.level);
        rep.push(`${r.ok ? 'OK ' : 'MISSED '} ${c.criterion}: ${c.level}${r.why ? ' [' + r.why + ']' : ''}`);
        status(rep.join('\n') + '\n...');
        await sleep(600);
      }
      await sleep(1500);
      if (!stillHere()) throw new Error('the page moved to another student during the fill; nothing more was written');
      const html = feedbackFor(ctx.name, rec.missed);
      if (norm(htmlText(readFeedbackHtml())) === norm(htmlText(html))) rep.push('OK  Feedback already there');
      else { const ok = await setFeedback(html); rep.push(`${ok ? 'OK ' : 'MISSED '} Feedback${String(rec.missed || '').trim() ? '' : ' (no missed points, excellent work note)'}`); }
      if (onPage.length) {
        await sleep(2500);
        rep.push('Check after filling:');
        for (const line of rubricSnapshot()) rep.push('   ' + line);
      }
      rep.push('Review, then Save Draft or Publish yourself.');
    } catch (err) {
      rep.push('ERROR: ' + (err && err.message ? err.message : err));
      console.error('[Maine Grader]', err);
    } finally {
      filling = false;
      status(rep.join('\n'));
    }
  }

  // Discussion with no posts after the discussion closes: grade 0 and the not accepted late note (rubric left alone).
  async function fillDiscussionMissing(ctx) {
    const rep = [`Filling ${ctx.name} (discussion, no assessable posts)`];
    filling = true;
    status(`Filling ${ctx.name}...`);
    try {
      const due = getDue(ctx.topic);
      const end = due.replies || due.initial;
      const exText = htmlText(readFeedbackHtml());
      if (!end) { rep.push('No posts yet, and no due date is set in the panel, so nothing was written.'); return; }
      if (Date.now() <= end) { rep.push(`No posts yet, but the discussion is open until ${fmt(end)}. Nothing was written.`); return; }
      if (MISSING_RE.test(exText)) { rep.push('No posts. The note is already there; nothing changed.'); return; }
      const first = ctx.name.split(/\s+/)[0];
      const note = `<p>${first},</p><p>I did not find your ${ctx.topic}. Unfortunately, discussions are not accepted late.</p><p>${SIGNATURE}</p>`;
      const ok = await setFeedback(note);
      rep.push(`${ok ? 'OK ' : 'MISSED '} Not accepted late note written`);
      const inp = gradeInput();
      if (!inp) rep.push('MISSED  Grade: could not find the Overall Grade box, enter 0 by hand');
      else if (inp.value !== '' && parseFloat(inp.value) === 0) rep.push('OK  Grade already 0');
      else { setNativeValue(inp, 0); await sleep(600); rep.push(parseFloat((gradeInput() || {}).value) === 0 ? 'OK  Grade set to 0' : 'MISSED  Grade: enter 0 by hand'); }
      rep.push('Review, then Save Draft or Publish yourself.');
    } catch (err) {
      rep.push('ERROR: ' + (err && err.message ? err.message : err));
    } finally {
      filling = false;
      status(rep.join('\n'));
    }
  }

  async function fillCurrent() {
    if (filling) return;
    const ctx = getContext();
    if (!ctx.name) { status('Could not read the student name on this page yet. Wait a moment and try again.'); return; }
    if (ctx.looksLikeDiscussion) { status('This looks like a discussion. The Maine grader is for assignments only.'); return; }
    if (ctx.mode === 'assignment') return fillAssignment(ctx);
    {
      const lines = getPostsLines();
      const noPosts = !parsePosts(lines).length && (lines.some(l => /^posts?\s*:\s*0\b/i.test(l)) || /no (assessable )?posts/i.test(lines.join(' ')) || /no assessable posts/i.test(deepLines(document.body, false).join(' ')));
      if (noPosts) return fillDiscussionMissing(ctx);
    }
    const data = GM_getValue(K.json, null);
    if (!data) { status('Load the JSON file first.'); return; }
    const rec = findRecord(data, ctx.name);
    if (!rec) { status(`No JSON entry for "${ctx.name}".`); return; }
    const stillHere = () => { const c = getContext(); return c.idx === ctx.idx && norm(c.name) === norm(ctx.name); };
    filling = true;
    status(`Filling ${ctx.name}...`);
    const rep = [`Filling ${ctx.name} (script v${typeof GM_info !== 'undefined' && GM_info.script ? GM_info.script.version : '?'})`];
    try {
      const tlc = getTL();
      const names = (rec.criteria || []).map(c => c.criterion).concat([tlc.criterion]);
      const onPage = (await ensureRubricOpen()).map(c => c.name);
      if (onPage.length) {
        const bad = (rec.criteria || []).map(c => c.criterion).filter(n => !onPage.some(x => norm(x) === norm(n)));
        if (bad.length) rep.push(`JSON criteria not on this rubric: ${bad.join(', ')}`, `This rubric has: ${onPage.join(', ')}`);
      } else rep.push('Could not find the rubric on this page. Expand it and try again.');
      const doCriterion = async (name, level, comment) => {
        let ok, why = '';
        if (onPage.length) { const r = await pickRubricLevel(name, level); ok = r.ok; why = r.why ? ` [${r.why}]` : ''; }
        else ok = await selectLevel(name, level, false, names);
        await sleep(500);
        let fb = '';
        if (comment) {
          const done = onPage.length ? await fillRubricComment(name, comment) : await fillCriterionFeedback(name, comment, names);
          fb = done ? ', comment OK' : ', comment MISSED';
        }
        rep.push(`${ok ? 'OK ' : 'MISSED '} ${name}: ${level}${why}${fb}`);
        status(rep.join('\n') + '\n...');
        await sleep(400);
      };
      // Timeliness from the captured initial post time.
      const cap = loadCap();
      const due = getDue(cap.topic || ctx.topic);
      const liveLines = getPostsLines();
      const livePosts = parsePosts(liveLines);
      const paneLoaded = liveLines.some(l => /^posts?\s*:\s*\d/i.test(l));   // "Post: 0 threads, 0 replies" still counts
      const capItem = Object.values(cap.items || {}).find(s => norm(s.name) === norm(ctx.name)) || (cap.items || {})[ctx.idx] || null;
      const postsForTimeliness = (livePosts.length || paneLoaded) ? livePosts : (capItem ? capItem.posts : null);
      const doTimeliness = async () => {
        if (postsForTimeliness && due.initial) {
          const init = initialPost(postsForTimeliness);
          const tl = timeliness(init && init.time, due.initial);
          await doCriterion(tlc.criterion, tlc[tl.key], tlc[tl.key + 'Fb']);
          rep.push(`   (${tl.text})`);
        } else {
          rep.push(`SKIPPED ${tlc.criterion}: ${due.initial ? 'no posts found for this student' : 'no Thursday due date set for this topic'}`);
        }
      };
      const jsonCrit = (rec.criteria || []).filter(c => norm(c.criterion) !== norm(tlc.criterion));
      // Work through the criteria in the order the rubric shows them.
      const order = onPage.length ? onPage : jsonCrit.map(c => c.criterion).concat([tlc.criterion]);
      const done = new Set();
      for (const name of order) {
        if (norm(name) === norm(tlc.criterion)) { await doTimeliness(); done.add(norm(name)); continue; }
        const c = jsonCrit.find(x => norm(x.criterion) === norm(name));
        if (c) { await doCriterion(c.criterion, c.level, c.feedback); done.add(norm(c.criterion)); }
      }
      for (const c of jsonCrit) if (!done.has(norm(c.criterion))) await doCriterion(c.criterion, c.level, c.feedback);
      if (!done.has(norm(tlc.criterion)) && !onPage.length) await doTimeliness();
      if (rec.overallLevel) {
        const ok = await selectLevel('Overall Score', rec.overallLevel, true);
        rep.push(`${ok ? 'OK ' : 'MISSED '} Overall Score: ${rec.overallLevel}`);
      }
      await sleep(900);
      if (rec.grade !== null && rec.grade !== undefined && rec.grade !== '') rep.push(`${setGrade(rec.grade) ? 'OK ' : 'MISSED '} Grade: ${rec.grade}`);
      if (!stillHere()) throw new Error('the page moved to another student during the fill; nothing more was written');
      let feedback = rec.feedback;
      if (paperOn(cap.topic || ctx.topic)) {
        const paper = (rec.paper && findPaperByName(rec.paper)) || detectPaper(postsForTimeliness || (capItem && capItem.posts));
        if (paper) { feedback = withPaperComment(feedback, paper, ctx.name); rep.push(`OK  Paper: ${paper.name}${rec.paper ? ' (from JSON)' : ''}, comment added`); }
        else rep.push('MISSED Paper: could not tell which paper; no paper comment added. Add "paper" to this student in the JSON, or add the comment yourself.');
      }
      if (feedback) {
        try { GM_setClipboard(feedback, 'html'); } catch (e) { /* ignore */ }
        rep.push(`${(await setFeedback(feedback)) ? 'OK ' : 'MISSED (copied, paste with Ctrl+V)'} Feedback`);
      }
      if (onPage.length) {
        await sleep(2500);
        rep.push('Check after filling:');
        for (const line of rubricSnapshot()) rep.push('   ' + line);
      }
      rep.push('Review, then Save Draft or Publish yourself.');
    } catch (err) {
      rep.push('ERROR: ' + (err && err.message ? err.message : err));
      console.error('[Discussion Grader]', err);
    } finally { filling = false; }
    status(rep.join('\n'));
  }

  /* ------------------------------------------------------------------ */
  /* Diagnose: outline of the page so the selectors can be tuned         */
  /* ------------------------------------------------------------------ */
  function diagnose() {
    const out = [];
    (function walk(n, depth) {
      if (out.length > 12000) return;
      if (n.nodeType === 1) {
        const el = n;
        if (el.id === 'mg-panel' || /^(SCRIPT|STYLE|SVG|PATH)$/i.test(el.tagName)) return;
        const r = el.getAttribute('role'), al = labelOf(el), dt = directText(el).slice(0, 90);
        const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
        const interesting = el.tagName.includes('-') || r || al || /^(INPUT|BUTTON|TEXTAREA|IFRAME|TD|SELECT)$/.test(el.tagName) || el.isContentEditable || dt;
        if (interesting) out.push(`${'  '.repeat(depth)}<${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}${r ? ' role=' + r : ''}${al ? ' label="' + al.slice(0, 90) + '"' : ''}${el.shadowRoot ? ' [shadow]' : ''}> ${dt}`);
        const d = depth + (interesting ? 1 : 0);
        if (el.shadowRoot) walk(el.shadowRoot, d);
        if (el.tagName === 'IFRAME') { try { const doc = el.contentDocument; if (doc) walk(doc.documentElement, d); } catch (e) { /* ignore */ } }
        for (const c of el.children) walk(c, d);
      } else if (n.nodeType === 11) { for (const c of n.children) walk(c, depth); }
    })(document.documentElement, 0);
    download('brightspace page outline.txt', out.join('\n'), 'text/plain');
  }

  /* ------------------------------------------------------------------ */
  /* Panel                                                                */
  /* ------------------------------------------------------------------ */
  let panel, statusEl;
  function status(msg) { if (statusEl) statusEl.textContent = msg; }

  function buildPanel() {
    if (document.getElementById('mg-panel')) return;
    panel = document.createElement('div');
    panel.id = 'mg-panel';
    panel.innerHTML = `
      <style>
        #mg-panel{position:fixed;left:12px;bottom:12px;z-index:2147483000;width:310px;background:#fff;border:1px solid #9aa4b1;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.18);font:13px/1.35 system-ui,Segoe UI,Arial,sans-serif;color:#202122}
        #mg-panel .hd{background:#1b4f72;color:#fff;padding:7px 10px;border-radius:8px 8px 0 0;cursor:pointer;font-weight:600;display:flex;justify-content:space-between}
        #mg-panel .bd{padding:8px 10px;max-height:80vh;overflow:auto}
        #mg-panel textarea{font:12px system-ui,Arial;resize:vertical}
        #mg-panel .sec{font-weight:600;margin:6px 0 4px;color:#1b4f72}
        #mg-panel label{display:block;font-size:12px;margin:3px 0 1px}
        #mg-panel textarea,#mg-panel input[type=text],#mg-panel input[type=datetime-local]{width:100%;box-sizing:border-box;font-size:12px}
        #mg-panel button{margin:3px 3px 0 0;padding:4px 8px;font-size:12px;border:1px solid #1b4f72;border-radius:4px;background:#eef3f9;color:#1b4f72;cursor:pointer}
        #mg-panel button.pri{background:#1b4f72;color:#fff}
        #mg-panel pre{white-space:pre-wrap;background:#f5f6f8;border-radius:4px;padding:6px;margin:8px 0 0;max-height:170px;overflow:auto;font:12px/1.3 system-ui,Arial}
        #mg-panel.min .bd{display:none}
        #mg-panel.drop{outline:3px dashed #1b4f72;outline-offset:2px;background:#eef3f9}
        #mg-panel .dz{border:2px dashed #9aa4b1;border-radius:6px;padding:6px;text-align:center;color:#555;font-size:12px;margin-top:5px}
      </style>
      <div class="hd"><span id="dg-title">Maine Assignment Grader</span><span id="dg-tog">_</span></div>
      <div class="bd">
        <pre id="dg-status" style="margin:0 0 6px">Ready.</pre>
        <div class="sec" id="dg-sec1">1. Collect submissions</div>
        <input type="hidden" id="dg-due1"><input type="hidden" id="dg-due2">
        <div>
          <button class="pri" id="dg-collect1">Collect This Student</button><button class="pri" id="dg-collect">Collect All</button><button id="dg-stop">Stop</button>
          <button id="dg-doc">Download Doc</button><button id="dg-clear">Clear</button>
        </div>
        <div id="dg-asg-opts" style="display:none;margin-top:4px">
          <label style="display:block"><input type="checkbox" id="dg-dl"> put each student's files in the Collect All zip</label>
        </div>
        <div class="sec">2. Fill from JSON</div>
        <div>
          <button id="dg-load">Load JSON</button><button class="pri" id="dg-fill">Fill This Student</button>
          <label style="display:inline"><input type="checkbox" id="dg-auto"> auto fill on next student</label>
        </div>
        <div class="dz" id="dg-dz">drag the JSON file here, or drag downloaded student zips here to combine them with the export</div>
        <div><button id="dg-diag">Diagnose Page</button></div>
        <input type="file" id="dg-file" accept=".json,.txt,application/json,text/plain" style="display:none">
      </div>`;
    document.body.appendChild(panel);
    statusEl = panel.querySelector('#dg-status');
    const $ = s => panel.querySelector(s);

    $('.hd').onclick = () => panel.classList.toggle('min');
    if (getContext().mode !== 'assignment') $('#dg-dz').textContent = 'drag the JSON file here';
    if (getContext().mode === 'assignment') {
      $('#dg-asg-opts').style.display = 'block';
      $('#dg-dl').checked = !!GM_getValue('dg_dlfiles', true);
      $('#dg-dl').onchange = e => GM_setValue('dg_dlfiles', e.target.checked);
    }
    const topic = getContext().topic;
    const d = getDue(topic).raw;
    $('#dg-due1').value = d.initial || '';
    $('#dg-due2').value = d.replies || '';
    const saveDue = () => GM_setValue(dueKey(getContext().topic), { initial: $('#dg-due1').value, replies: $('#dg-due2').value });
    $('#dg-due1').onchange = saveDue;
    $('#dg-due2').onchange = saveDue;

    $('#dg-collect1').onclick = () => { saveDue(); collectOne(); };
    $('#dg-collect').onclick = () => {
      saveDue();
      const c = getContext();
      if (c.idx && c.idx !== 1 && !confirm(`You are on user ${c.idx} of ${c.total}. Collect from here to the end?`)) return;
      collectRun();
    };
    $('#dg-stop').onclick = () => { GM_setValue(K.run, false); status('Stopping after the current student.'); };
    $('#dg-doc').onclick = downloadDoc;
    $('#dg-clear').onclick = () => { if (confirm('Clear all captured posts?')) { for (const k of Object.keys(zipBuffer)) delete zipBuffer[k]; saveCap({ topic: '', course: '', total: 0, items: {}, rubric: [] }); status('Cleared.'); } };
    $('#dg-load').onclick = () => $('#dg-file').click();
    const loadJsonFile = async f => {
      if (!f) return;
      try {
        const data = JSON.parse((await f.text()).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
        if (!data || !Array.isArray(data.students)) throw new Error('no "students" list found');
        GM_setValue(K.json, data);
        status(`Loaded ${data.students.length} students for "${data.topic || 'unknown topic'}" from ${f.name}.`);
      } catch (err) { status('That file is not valid grading JSON: ' + err.message); }
    };
    $('#dg-file').onchange = async e => { await loadJsonFile(e.target.files[0]); e.target.value = ''; };
    // Grading JSON saved without a .json ending (for example .txt): recognize it by its contents.
    const findGradingJson = async list => {
      for (const f of list) {
        if (f.size > 5 * 1048576 || /\.(zip|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif)$/i.test(f.name)) continue;
        try {
          let t = (await f.text()).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
          const d = JSON.parse(t);
          if (d && Array.isArray(d.students)) return new File([t], f.name, { type: 'application/json' });
        } catch (e) { /* not JSON */ }
      }
      return null;
    };

    // Drag and drop: drop the JSON file anywhere on the panel.
    const hasFiles = e => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    let depth = 0;
    panel.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); depth++; panel.classList.add('drop'); });
    panel.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; });
    panel.addEventListener('dragleave', e => { if (!hasFiles(e)) return; e.stopPropagation(); if (--depth <= 0) { depth = 0; panel.classList.remove('drop'); } });
    panel.addEventListener('drop', async e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation();
      depth = 0; panel.classList.remove('drop');
      panel.classList.remove('min');
      const files = Array.from(e.dataTransfer.files || []);
      const json = files.find(x => /\.json$/i.test(x.name)) || await findGradingJson(files);
      if (json) { await loadJsonFile(json); return; }
      // Combining downloaded files into one zip is only for assignments. On a discussion,
      // a stray drop (for example a .md dragged past the panel) must not build a zip.
      if (getContext().mode !== 'assignment' || loadCap().mode !== 'assignment') {
        status('That file is not grading JSON (it needs a "students" list). Nothing was loaded or downloaded.');
        return;
      }
      await combineDropped(files);
    });
    $('#dg-fill').onclick = fillCurrent;
    $('#dg-auto').checked = !!GM_getValue(K.auto, false);
    $('#dg-auto').onchange = e => GM_setValue(K.auto, e.target.checked);
    $('#dg-diag').onclick = diagnose;

    const cap = loadCap();
    const n = Object.keys(cap.items).length;
    if (n) status(`${n} students already captured for "${cap.topic}".`);
    if (getContext().looksLikeDiscussion) status('This looks like a discussion. The Maine grader is for assignments only.');
  }

  /* ------------------------------------------------------------------ */
  /* Start up                                                             */
  /* ------------------------------------------------------------------ */
  let lastSig = '';
  async function boot() {
    for (let i = 0; i < 120; i++) {
      const c = getContext();
      if (c.idx) { buildPanel(); lastSig = sig(c); break; }
      await sleep(2000);
    }
    if (!panel) return;
    if (GM_getValue(K.run, false)) { status('Resuming collection...'); GM_setValue(K.run, false); await sleep(1500); collectRun(); }
    setInterval(async () => {
      if (running || filling) return;
      const c = getContext();
      if (!c.idx) return;
      const s = sig(c);
      if (s === lastSig) return;
      lastSig = s;
      if (!GM_getValue(K.auto, false)) return;
      if (c.mode !== 'assignment' && !GM_getValue(K.json, null)) {
        const ln = getPostsLines();
        if (!(!parsePosts(ln).length && (ln.some(l => /^posts?\s*:\s*0\b/i.test(l)) || /no assessable posts/i.test(deepLines(document.body, false).join(' '))))) return;
      }
      await sleep(2500);
      const again = getContext();
      if (sig(again) !== s || !again.name) return;          // still loading; next tick will retry
      fillCurrent();
    }, 2000);
  }
  boot();
})();