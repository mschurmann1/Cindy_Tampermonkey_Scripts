// ==UserScript==
// @name         Canvas: New Quiz Upload Check
// @namespace    mschurmann
// @version      1.3
// @description  In SpeedGrader for a New Quiz with File Upload questions, checks which questions have an uploaded file and fills the rubric: highest rating when work is uploaded, lowest when it is not. Check Uploads does the student on screen; Check All does the whole class.
// @match        https://*.instructure.com/*
// @match        https://*/courses/*/gradebook/speed_grader*
// @downloadURL  https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/new-quiz-upload-check.user.js
// @updateURL    https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/new-quiz-upload-check.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const TAG = '[New Quiz Upload Check]';
  const MSG_REQ = 'nqUploadCheck:request';
  const MSG_RES = 'nqUploadCheck:result';

  const inFrame = window.top !== window;
  const isSpeedGrader = /\/courses\/\d+\/gradebook\/speed_grader/.test(location.pathname) && !inFrame;

  // =====================================================================
  // Part 1: inside the New Quizzes frame. Reads the questions on screen.
  // =====================================================================
  // Scanner functions are used both inside quiz frames and on the SpeedGrader page itself.
  {
    const SIZE_RE = /(^|[^\w.,])\d[\d,.]*\s*(?:bytes|[KMG]i?B)(?![a-z])/i;
    const SIZE_ONLY = /^\(?\s*\d[\d,.]*\s*(?:bytes|[KMG]i?B)\s*\)?$/i;

    const leaves = () => [...document.querySelectorAll('body *')].filter((e) => e.childElementCount === 0);
    const isUploadLabel = (e) => { const t = (e.textContent || '').trim(); return t.length < 60 && /(^|\s)File Upload$/.test(t); };

    // Reads the page in order: everything after question N's "File Upload" label and
    // before the next question's label belongs to question N, however the page nests it.
    function scan() {
      const leafList = leaves();
      const at = [];
      leafList.forEach((e, i) => { if (isUploadLabel(e)) at.push(i); });
      return at.map((li, k) => {
        const end = k + 1 < at.length ? at[k + 1] : leafList.length;
        const start = k > 0 ? at[k - 1] + 1 : 0;
        // Question number: nearest number-only text just before the label.
        let n = k + 1;
        for (let j = li - 1; j >= Math.max(start, li - 8); j--) {
          const t = (leafList[j].textContent || '').trim();
          if (/^\d{1,3}$/.test(t)) { n = Number(t); break; }
        }
        const region = leafList.slice(li + 1, end);
        const sizeHit = region.find((e) => {
          const t = (e.textContent || '').trim();
          return t && t.length < 120 && (SIZE_ONLY.test(t) || SIZE_RE.test(t));
        });
        const imgHit = region.find((e) => e.tagName === 'IMG' && (e.naturalWidth || e.width || 0) >= 60 && !/\.svg(\?|$)/i.test(e.src || ''));
        return { n, hasFile: !!(sizeHit || imgHit), seen: sizeHit ? sizeHit.textContent.trim() : (imgHit ? 'image' : '') };
      });
    }

    // Waits until the questions have finished drawing (same count twice in a row).
    function scanWhenReady(timeoutMs = 25000) {
      return new Promise((resolve) => {
        const start = Date.now();
        let last = -1;
        let stable = 0;
        const tick = () => {
          const q = scan();
          if (q.length && q.length === last) stable++; else stable = 0;
          last = q.length;
          if (stable >= 2) return resolve({ ok: true, questions: q });
          if (Date.now() - start > timeoutMs) {
            return resolve(q.length ? { ok: true, questions: q } : { ok: false, error: 'No File Upload questions found on this page.' });
          }
          setTimeout(tick, 600);
        };
        tick();
      });
    }

    window.__nqScan = { scan, scanWhenReady };
    if (inFrame) {
    let cached = null;
    const result = () => (cached = cached || scanWhenReady());

    // Report on its own once loaded (used by Check All), and answer requests (used by Check Uploads).
    // Report on its own only when this frame really holds File Upload questions.
    result().then((r) => {
      if (!r.ok) return;
      console.log(TAG, 'quiz frame scan', location.hostname, r.questions);
      try { window.top.postMessage({ type: MSG_RES, auto: true, ...r }, '*'); } catch (e) { /* ignore */ }
    });
    window.addEventListener('message', async (e) => {
      if (!e.data || e.data.type !== MSG_REQ) return;
      cached = null; // fresh look in case the page changed
      const r = await result();
      try { e.source.postMessage({ type: MSG_RES, id: e.data.id, ...r }, '*'); } catch (err) { /* ignore */ }
    });
      return;
    }
  }

  if (!isSpeedGrader) return;

  // =====================================================================
  // Part 2: SpeedGrader. Buttons, rubric saving, Check All.
  // =====================================================================

  const courseId = (location.pathname.match(/\/courses\/(\d+)/) || [])[1];
  const assignId = new URLSearchParams(location.search).get('assignment_id');
  if (!courseId || !assignId) return;

  function getStudentId() {
    const fromSelect = document.querySelector('#students_selectmenu option:checked');
    if (fromSelect && fromSelect.value) return fromSelect.value;
    const m = location.search.match(/student_id=([0-9]+)/);
    if (m) return m[1];
    const h = decodeURIComponent(location.hash || '').match(/student_id"?\s*[:=]\s*"?([0-9]+)/);
    return h ? h[1] : null;
  }
  function getCsrfToken() {
    const m = document.cookie.match(/(_csrf_token|csrfToken)=([^;]+)/);
    return m ? decodeURIComponent(m[2]) : '';
  }
  async function getJSON(url) {
    const res = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { data: JSON.parse((await res.text()).replace(/^while\(1\);/, '')), link: res.headers.get('Link') || '' };
  }
  async function getAll(url) {
    const out = [];
    let next = url;
    while (next) {
      const { data, link } = await getJSON(next);
      out.push(...data);
      const m = link.split(',').find((p) => /rel="next"/.test(p));
      next = m ? m.match(/<([^>]+)>/)[1] : null;
    }
    return out;
  }

  let assignmentPromise = null;
  const getAssignment = () => (assignmentPromise = assignmentPromise || getJSON(`/api/v1/courses/${courseId}/assignments/${assignId}`).then((r) => r.data));

  // ---- Status box ----
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#0c2340;color:#fff;padding:10px 16px;border-radius:6px;font:14px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,0.3);display:none;max-width:560px;white-space:pre-wrap;';
  document.body.appendChild(box);
  let hideTimer = null;
  function say(text, ms) {
    clearTimeout(hideTimer);
    box.textContent = text;
    box.style.display = 'block';
    if (ms) hideTimer = setTimeout(() => { box.style.display = 'none'; }, ms);
  }

  // ---- Map scan results onto the rubric ----
  // Rubric rows named "Question N" match quiz question N; otherwise rows match questions in order.
  function buildAssessment(assignment, questions) {
    const crit = assignment.rubric || [];
    const byNum = new Map(questions.map((q) => [q.n, q]));
    const p = new URLSearchParams();
    p.append('rubric_assessment[assessment_type]', 'grading');
    const flags = [];
    let total = 0;
    crit.forEach((c, i) => {
      const num = Number((String(c.description).match(/(\d+)/) || [])[1]);
      const q = (num && byNum.get(num)) || questions[i];
      const has = !!(q && q.hasFile);
      flags.push(has ? 1 : 0);
      const ratings = c.ratings || [];
      const r = ratings.length ? ratings.reduce((a, b) => (has ? (b.points > a.points ? b : a) : (b.points < a.points ? b : a))) : null;
      const pts = r ? r.points : (has ? c.points : 0);
      total += Number(pts) || 0;
      p.append(`rubric_assessment[${c.id}][points]`, pts);
      if (r) p.append(`rubric_assessment[${c.id}][rating_id]`, r.id);
      p.append(`rubric_assessment[${c.id}][comments]`, '');
    });
    if (!assignment.use_rubric_for_grading) p.append('submission[posted_grade]', String(total));
    return { params: p, flags, total };
  }

  async function saveRubric(studentId, params) {
    const res = await fetch(`/api/v1/courses/${courseId}/assignments/${assignId}/submissions/${studentId}`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': getCsrfToken() },
      body: params.toString(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  // ---- Check Uploads: the student on screen ----
  function allFrames(win, out = []) {
    for (let i = 0; i < win.frames.length; i++) {
      const f = win.frames[i];
      out.push(f);
      try { allFrames(f, out); } catch (e) { /* cannot list frames inside some frames */ }
    }
    return out;
  }

  // Looks for the questions on the SpeedGrader page itself first (newer SpeedGrader draws
  // New Quizzes right on the page), then asks every frame on the page.
  async function askVisibleQuiz(timeoutMs = 30000) {
    const local = window.__nqScan.scan();
    console.log(TAG, `this page: ${local.length} File Upload questions; frames on page: ${allFrames(window).length}`);
    if (local.length) {
      const r = await window.__nqScan.scanWhenReady(8000);
      console.log(TAG, 'scanned on the SpeedGrader page', r);
      return r;
    }
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve, reject) => {
      let lastFail = null;
      const replied = [];
      const finish = (fn, v) => { clearTimeout(timer); window.removeEventListener('message', onMsg); fn(v); };
      const timer = setTimeout(() => {
        console.log(TAG, 'frames that answered:', replied);
        if (lastFail) finish(resolve, lastFail);
        else finish(reject, new Error('No quiz questions were found on the page or in its frames. Press F12, open Console, and send the lines that start with [New Quiz Upload Check].'));
      }, timeoutMs);
      function onMsg(e) {
        if (!e.data || e.data.type !== MSG_RES || e.data.id !== id) return;
        replied.push(e.data.ok ? `ok (${e.data.questions.length} questions)` : e.data.error);
        if (e.data.ok) { console.log(TAG, 'scanned in a frame', e.data); finish(resolve, e.data); } else lastFail = e.data;
      }
      window.addEventListener('message', onMsg);
      allFrames(window).forEach((f) => { try { f.postMessage({ type: MSG_REQ, id }, '*'); } catch (e) { /* ignore */ } });
    });
  }

  const isUnsubmitted = (sub) => !!sub && (sub.workflow_state === 'unsubmitted' || (!sub.url && !sub.submitted_at && !(sub.attachments || []).length));

  function reloadWith(studentId, message) {
    try { sessionStorage.setItem('nqUploadCheckFlash', message); } catch (e) { /* ignore */ }
    const url = new URL(location.href);
    url.searchParams.set('student_id', studentId);
    if (url.href === location.href) location.reload(); else location.replace(url.href);
  }

  let busy = false;
  async function checkThisStudent() {
    if (busy) return;
    const studentId = getStudentId();
    if (!studentId) { say('Could not find the student ID.', 4000); return; }
    busy = true;
    say('Checking uploads…');
    try {
      const assignment = await getAssignment();
      if (!assignment.rubric || !assignment.rubric.length) throw new Error('This assignment has no rubric.');
      // No submission: lowest rating on every rubric row, nothing to scan.
      const sub = await getJSON(`/api/v1/courses/${courseId}/assignments/${assignId}/submissions/${studentId}`).then((r) => r.data).catch(() => null);
      const pageSaysNone = /does not have a submission for this assignment/i.test(document.body.innerText || '');
      if (pageSaysNone || isUnsubmitted(sub)) {
        await saveRubric(studentId, buildAssessment(assignment, []).params);
        reloadWith(studentId, 'No submission: zero credit saved on every rubric row.');
        return;
      }
      const scanRes = await askVisibleQuiz();
      if (!scanRes.ok) throw new Error(scanRes.error);
      console.log(TAG, 'questions found', scanRes.questions);
      if (!scanRes.questions.some((q) => q.hasFile)) {
        throw new Error(`Found ${scanRes.questions.length} File Upload questions but no files, so nothing was saved. If this student really uploaded nothing, use Zero Credit. Otherwise press F12 and send the Console to Matthew.`);
      }
      const { params, flags } = buildAssessment(assignment, scanRes.questions);
      await saveRubric(studentId, params);
      const got = flags.reduce((a, b) => a + b, 0);
      reloadWith(studentId, `Saved: work uploaded for ${got} of ${flags.length} questions.`);
    } catch (err) {
      say(`Check Uploads: ${err.message}`, 7000);
      busy = false;
    }
  }
  try {
    const flash = sessionStorage.getItem('nqUploadCheckFlash');
    if (flash) { sessionStorage.removeItem('nqUploadCheckFlash'); setTimeout(() => say(flash, 3500), 1500); }
  } catch (e) { /* ignore */ }

  // ---- Check All: every submitted student, each loaded in a hidden frame ----
  function loadHidden(url, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:-3000px;top:0;width:1200px;height:900px;opacity:0;pointer-events:none;border:0;';
      const done = (fn, v) => { clearTimeout(timer); window.removeEventListener('message', onMsg); frame.remove(); fn(v); };
      const timer = setTimeout(() => done(reject, new Error('timed out loading the quiz')), timeoutMs);
      function onMsg(e) {
        if (!e.data || e.data.type !== MSG_RES || !e.data.auto) return;
        let w = e.source;
        let mine = false;
        try { for (let k = 0; w && k < 8; k++) { if (w === frame.contentWindow) { mine = true; break; } if (w === w.parent) break; w = w.parent; } } catch (err) { /* ignore */ }
        if (mine) done(resolve, e.data);
      }
      window.addEventListener('message', onMsg);
      const u = new URL(url, location.origin);
      u.searchParams.set('display', 'borderless');
      frame.src = u.href;
      document.body.appendChild(frame);
    });
  }

  let stopAll = false;
  async function checkAll(btn) {
    if (busy) { stopAll = true; return; }
    busy = true;
    stopAll = false;
    try {
      say('Loading submissions…');
      const [assignment, subs] = await Promise.all([
        getAssignment(),
        getAll(`/api/v1/courses/${courseId}/assignments/${assignId}/submissions?include[]=rubric_assessment&include[]=user&per_page=100`),
      ]);
      if (!assignment.rubric || !assignment.rubric.length) throw new Error('This assignment has no rubric.');
      const hasRubric = (x) => x.rubric_assessment && Object.keys(x.rubric_assessment).length;
      const withUser = subs.filter((x) => x.user && x.user.id);
      const submitted = withUser.filter((x) => !isUnsubmitted(x) && x.url);
      const none = withUser.filter((x) => isUnsubmitted(x));
      const scored = submitted.filter(hasRubric);
      let todo = submitted.filter((x) => !hasRubric(x));
      let msg = `${submitted.length} students submitted.\n${scored.length} already have rubric scores.\n\nOK: check the ${todo.length} without rubric scores.`;
      if (!todo.length) msg = `${submitted.length} students submitted and all already have rubric scores.\n\nOK: check all ${submitted.length} again and replace their scores.`;
      if (!confirm(msg)) {
        if (todo.length && scored.length && confirm(`Check all ${submitted.length} instead, replacing existing rubric scores?`)) todo = submitted;
        else { busy = false; say('Check All cancelled.', 2500); return; }
      } else if (!todo.length) todo = submitted;
      const noneTodo = none.filter((x) => !hasRubric(x));
      let zeroList = [];
      if (noneTodo.length && confirm(`${noneTodo.length} student${noneTodo.length === 1 ? ' has' : 's have'} no submission and no rubric scores yet.\n\nOK: give them zero credit on every rubric row.\nCancel: leave them alone.`)) zeroList = noneTodo;

      btn.textContent = 'Stop';
      const failures = [];
      let full = 0;
      let zeroed = 0;
      let scannedSaved = 0;
      for (let i = 0; i < zeroList.length; i++) {
        if (stopAll) break;
        const x = zeroList[i];
        say(`Check All: zero credit for no submission, ${i + 1} of ${zeroList.length}\n${x.user.sortable_name || x.user.name}`);
        try { await saveRubric(x.user.id, buildAssessment(assignment, []).params); zeroed++; } catch (err) {
          failures.push(`${x.user.sortable_name || x.user.name}: ${err.message}`);
        }
      }
      for (let i = 0; i < todo.length; i++) {
        if (stopAll) break;
        const s = todo[i];
        const name = s.user.sortable_name || s.user.name;
        say(`Check All: ${i + 1} of ${todo.length}\n${name}`);
        try {
          const scanRes = await loadHidden(s.url);
          if (!scanRes.ok) throw new Error(scanRes.error);
          if (!scanRes.questions.some((q) => q.hasFile)) throw new Error(`no files found in ${scanRes.questions.length} questions, not saved`);
          const { params, flags } = buildAssessment(assignment, scanRes.questions);
          await saveRubric(s.user.id, params);
          scannedSaved++;
          if (flags.every((f) => f === 1)) full++;
        } catch (err) {
          failures.push(`${name}: ${err.message}`);
        }
      }
      const doneCount = stopAll ? '(stopped early) ' : '';
      const ok = scannedSaved + zeroed;
      say(`Check All ${doneCount}done. Saved ${ok}: ${full} with work on every question` + (zeroed ? `, ${zeroed} zero for no submission.` : '.') +
        (failures.length ? `\nNot saved (${failures.length}):\n${failures.join('\n')}` : '\nReload SpeedGrader to see the rubrics.'), failures.length ? 0 : 8000);
      if (failures.length) box.onclick = () => { box.style.display = 'none'; box.onclick = null; };
    } catch (err) {
      say(`Check All: ${err.message}`, 7000);
    }
    btn.textContent = 'Check All';
    busy = false;
  }

  // ---- Buttons: inside the Rubric Toolbar when it is there, otherwise their own bar ----
  function makeButton(label, color, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = `padding:6px 14px;border-radius:4px;border:none;cursor:pointer;font-size:13px;font-weight:500;background:${color};color:#fff;white-space:nowrap;`;
    b.addEventListener('click', () => onClick(b));
    return b;
  }

  async function addButtons() {
    const assignment = await getAssignment().catch(() => null);
    // Only for New Quizzes with a rubric.
    const newQuiz = assignment && (assignment.is_quiz_lti_assignment ||
      /quiz-lti/i.test((assignment.external_tool_tag_attributes || {}).url || ''));
    if (!assignment || !assignment.rubric || !assignment.rubric.length || !newQuiz) {
      console.log(TAG, 'not a New Quiz with a rubric; buttons not added');
      return;
    }
    const checkBtn = makeButton('Check Uploads', '#1D6B45', checkThisStudent);
    const allBtn = makeButton('Check All', '#E5541C', checkAll);
    let tries = 0;
    const timer = setInterval(() => {
      const toolbar = document.getElementById('rubric_toolbar');
      const headerReady = document.querySelector('[data-testid="graded-students-count"]');
      if (toolbar || (headerReady && tries > 5) || ++tries > 25) {
        clearInterval(timer);
        if (toolbar) {
          toolbar.insertBefore(allBtn, toolbar.firstChild);
          toolbar.insertBefore(checkBtn, toolbar.firstChild);
        } else {
          // Same spot the Rubric Toolbar uses: in the header, just left of the Graded count.
          const bar = document.createElement('div');
          bar.id = 'nq_upload_check_bar';
          const stats = document.querySelector('[data-testid="graded-students-count"]');
          const flex = stats ? stats.closest('[class*="flex-flex"]') : null;
          const item = flex ? flex.closest('[class*="flexItem"]') : null;
          if (item && item.parentNode) {
            bar.style.cssText = 'display:flex;gap:8px;align-items:center;margin-right:8px;';
            bar.append(checkBtn, allBtn);
            item.parentNode.insertBefore(bar, item);
          } else {
            bar.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;gap:8px;background:#fff;padding:4px;border-radius:6px;box-shadow:0 2px 6px rgba(0,0,0,0.25);';
            bar.append(checkBtn, allBtn);
            document.body.appendChild(bar);
          }
        }
        console.log(TAG, 'buttons added');
      }
    }, 400);
  }

  addButtons();
})();
