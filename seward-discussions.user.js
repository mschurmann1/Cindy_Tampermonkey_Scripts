// ==UserScript==
// @name         Rubric Toolbar (Seward Discussions, Cindy)
// @namespace    mschurmann.seward.cindy
// @version      1.1.0
// @downloadURL  https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/seward-discussions.user.js
// @updateURL    https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/seward-discussions.user.js
// @description  Seward County Community College Canvas SpeedGrader toolbar for graded discussions. Export for Claude pulls the rubric and every student's posts with on time and late flags. Score Rubric fills the rubric and row comments from Claude's JSON (Prefill and Scores), sets the Timeliness row from the post times, and posts the overall comment.
// @match        https://sewardcc.instructure.com/courses/*/gradebook/speed_grader*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

/*
 * CHANGELOG
 * 1.0.0  First version, built on the Rubric Toolbar (Vista) quiz and exam tools.
 *        Shows only on graded discussions.
 *        Buttons: Full Credit, Score Rubric, Zero Credit, Due Dates, Export for Claude, Export Rubric Scores.
 *        Export for Claude: the rubric, the discussion prompt and each student's initial post and replies,
 *          with ON TIME and LATE flags (initial post Thursday, replies Sunday) and the Timeliness score.
 *        Timeliness row (any rubric row with "timel" in its name or description) is set from the post times:
 *          initial post by 6am the day after the due date  -> full points
 *          6am that day to 6am the next day                -> 5.5 points
 *          after that, or no initial post                  -> 0
 *        Overall comment starts with the student's first name. Discussion #0 adds a welcome,
 *        Discussion #4 Course Reflection adds a thank you and best of luck. Zero Credit posts
 *        "I did not find your ... Unfortunately, discussions are not accepted late."
 * 1.1.0  Discussions with checkpoints (Reply to Topic and Required Replies): Canvas does not grade
 *        these from the rubric, so every save now also fills both grade boxes. Comprehension and
 *        Timeliness make up Reply to Topic; the other rubric rows make up Required Replies. Each box
 *        gets the share of its rows earned, times its points. Due dates come from the two checkpoints.
 *        Cindy's copy: comments are signed Cindy, and updates come from her site.
 */

(function () {
    'use strict';

    // ---- Settings ----
    var REPLY_DAYS_AFTER_INITIAL = 3;   // Thursday initial post, Sunday replies
    var ONE_DAY_LATE_POINTS = 5.5;      // Timeliness points from 6am the day after the due date to 6am the next day
    var TIMELINESS_MATCH = /timel/i;    // Rubric row set from the post times
    var TOPIC_ROW_MATCH = /comprehen|timel/i;  // Rows that make up Reply to Topic; every other row makes up Required Replies
    var TOOLBAR_ID = 'seward_toolbar';
    var FLASH_KEY = 'sewardCindyToolbarFlash';
    var LOG = '[SewardToolbar]';

    // ---- Overall comments ----
    // {First} becomes the student's first name; {Assignment} the discussion's name.
    var DISCUSSION_COMMENT =
        '{First},\n' +
        'Please review the rubric for feedback on each criterion.\n' +
        '\n' +
        'Cindy';
    var WELCOME_COMMENT =
        '{First},\n' +
        'Welcome to the course! I am glad to have you in class this semester, and I look forward to reading your posts. ' +
        'Please review the rubric for feedback on each criterion, and reach out any time you have questions.\n' +
        '\n' +
        'Cindy';
    var REFLECTION_COMMENT =
        '{First},\n' +
        'Thank you for all your hard work this semester. It has been a pleasure having you in class, and I wish you the best of luck in your future courses. ' +
        'Please review the rubric for feedback on each criterion.\n' +
        '\n' +
        'Cindy';
    var MISSING_COMMENT =
        '{First},\n' +
        'I did not find your {Assignment}. Unfortunately, discussions are not accepted late.\n' +
        '\n' +
        'Cindy';

    var busy = false;

    // ---- Helpers ----
    function ids() {
        var m = location.pathname.match(/\/courses\/(\d+)\//);
        var p = new URLSearchParams(location.search);
        return { course: m ? m[1] : null, assign: p.get('assignment_id'), student: p.get('student_id') };
    }

    function getCsrfToken() {
        var m = document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    }

    function getJSON(url) {
        return fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
            .then(function (r) {
                if (!r.ok) throw new Error('Request failed (' + r.status + ') for ' + url);
                var next = null, link = r.headers.get('Link');
                if (link) {
                    link.split(',').forEach(function (part) {
                        var mm = part.match(/<([^>]+)>;\s*rel="next"/);
                        if (mm) next = mm[1];
                    });
                }
                return r.json().then(function (data) { return { data: data, next: next }; });
            });
    }

    function getAll(url, acc) {
        acc = acc || [];
        return getJSON(url).then(function (res) {
            acc = acc.concat(res.data);
            return res.next ? getAll(res.next, acc) : acc;
        });
    }

    function round2(x) { return Math.round(x * 100) / 100; }

    var assignmentCache = null;
    function loadAssignment() {
        if (assignmentCache) return assignmentCache;
        var i = ids();
        assignmentCache = getJSON('/api/v1/courses/' + i.course + '/assignments/' + i.assign + '?include[]=checkpoints').then(function (r) { return r.data; });
        assignmentCache.catch(function () { assignmentCache = null; });
        return assignmentCache;
    }

    function loadSubmissions() {
        var i = ids();
        return getAll('/api/v1/courses/' + i.course + '/assignments/' + i.assign +
            '/submissions?include[]=user&include[]=rubric_assessment&per_page=100')
            .then(function (subs) {
                return subs.filter(function (s) { return s.user && s.user.name !== 'Test Student'; });
            });
    }

    function isDiscussion(a) { return (a.submission_types || []).indexOf('discussion_topic') !== -1; }

    // ---- Messages ----
    function showMsg(text) {
        var box = document.getElementById('seward_msg');
        if (!box) {
            box = document.createElement('div');
            box.id = 'seward_msg';
            box.style.cssText = 'position:fixed;top:70px;left:50%;transform:translateX(-50%);z-index:100000;' +
                'background:#fff;border:2px solid #0b5394;border-radius:8px;padding:12px 18px;max-width:560px;' +
                'font:14px/1.4 sans-serif;color:#222;box-shadow:0 4px 16px rgba(0,0,0,.25);white-space:pre-wrap';
            document.body.appendChild(box);
        }
        box.textContent = text;
    }
    function closeMsg() { var b = document.getElementById('seward_msg'); if (b) b.remove(); }

    function flashAfterReload() {
        var t = sessionStorage.getItem(FLASH_KEY);
        if (!t) return;
        sessionStorage.removeItem(FLASH_KEY);
        showMsg(t);
        setTimeout(closeMsg, 4000);
    }

    function reloadSameStudent(studentId, message) {
        sessionStorage.setItem(FLASH_KEY, message);
        var url = new URL(location.href);
        url.searchParams.set('student_id', studentId);
        location.href = url.toString();
    }

    // =====================================================================
    // ---- Discussion posts, due dates and timeliness ----
    // =====================================================================
    var DAY = 86400000;
    function dueKey() { return 'sewardDue:' + ids().course + ':' + ids().assign; }

    // Saved dates win. Otherwise the Canvas due date: a Sunday due date is the replies date
    // (initial post 3 days earlier), any other day is the initial post date.
    function dueDates(a) {
        try {
            var saved = JSON.parse(localStorage.getItem(dueKey()) || 'null');
            if (saved && saved.initial) return { initial: new Date(saved.initial), replies: new Date(saved.replies), saved: true };
        } catch (e) { /* ignore */ }
        var cps = checkpointsOf(a);
        var topicCp = cps.filter(function (c) { return c.tag === 'reply_to_topic'; })[0];
        var entryCp = cps.filter(function (c) { return c.tag === 'reply_to_entry'; })[0];
        if (topicCp && topicCp.due_at) {
            var t0 = new Date(topicCp.due_at);
            return { initial: t0, replies: entryCp && entryCp.due_at ? new Date(entryCp.due_at) : new Date(t0.getTime() + REPLY_DAYS_AFTER_INITIAL * DAY), saved: false };
        }
        if (!a.due_at) return { initial: null, replies: null, saved: false };
        var d = new Date(a.due_at);
        if (d.getDay() === 0) return { initial: new Date(d.getTime() - REPLY_DAYS_AFTER_INITIAL * DAY), replies: d, saved: false };
        return { initial: d, replies: new Date(d.getTime() + REPLY_DAYS_AFTER_INITIAL * DAY), saved: false };
    }

    function timelinessWindows(initialDue) {
        var onTimeEnd = new Date(initialDue); onTimeEnd.setDate(onTimeEnd.getDate() + 1); onTimeEnd.setHours(6, 0, 0, 0);
        var oneDayEnd = new Date(onTimeEnd); oneDayEnd.setDate(oneDayEnd.getDate() + 1);
        return { onTimeEnd: onTimeEnd, oneDayEnd: oneDayEnd };
    }

    function fmt(d) {
        return d ? d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'not set';
    }
    function howLate(ms) {
        var mins = Math.round(ms / 60000);
        if (mins < 60) return mins + ' min';
        var h = Math.floor(mins / 60);
        if (h < 48) return h + ' h ' + (mins % 60) + ' min';
        return Math.floor(h / 24) + ' days ' + (h % 24) + ' h';
    }

    function htmlToText(html) {
        if (!html) return '';
        var doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('img.equation_image, img[data-equation-content]').forEach(function (img) {
            var tex = img.getAttribute('data-equation-content') || img.getAttribute('alt') || '';
            img.replaceWith(doc.createTextNode(' $' + tex + '$ '));
        });
        doc.querySelectorAll('img').forEach(function (img) { img.replaceWith(doc.createTextNode(' [image' + (img.alt ? ': ' + img.alt : '') + '] ')); });
        doc.querySelectorAll('a').forEach(function (a) {
            var href = a.getAttribute('href') || '';
            if (/^https?:/.test(href) && a.textContent.trim() && a.textContent.indexOf(href) === -1) a.append(' (' + href + ')');
        });
        doc.querySelectorAll('br').forEach(function (b) { b.replaceWith('\n'); });
        doc.querySelectorAll('li').forEach(function (li) { li.prepend('* '); });
        doc.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, tr, blockquote, pre').forEach(function (el) { el.append('\n'); });
        return doc.body.textContent.replace(/ /g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    function wordCount(t) { return (t.match(/\S+/g) || []).length; }

    var topicCache = null, entriesCache = null;
    function loadTopic(a) {
        if (topicCache) return topicCache;
        var i = ids();
        var tid = a.discussion_topic && a.discussion_topic.id;
        if (!tid) return Promise.reject(new Error('This assignment has no discussion topic.'));
        topicCache = getJSON('/api/v1/courses/' + i.course + '/discussion_topics/' + tid).then(function (r) { return r.data; });
        return topicCache;
    }

    // Every post and reply in the discussion (all groups for a group discussion), flattened.
    function loadEntries(a) {
        if (entriesCache) return entriesCache;
        var i = ids();
        entriesCache = loadTopic(a).then(function (topic) {
            var kids = topic.group_topic_children || [];
            var urls = kids.length
                ? kids.map(function (c) { return '/api/v1/groups/' + c.group_id + '/discussion_topics/' + c.id + '/view'; })
                : ['/api/v1/courses/' + i.course + '/discussion_topics/' + topic.id + '/view'];
            return Promise.all(urls.map(function (u) { return getJSON(u).then(function (r) { return r.data; }, function () { return null; }); }));
        }).then(function (views) {
            var names = {}, flat = [];
            views.forEach(function (v) {
                if (!v) return;
                (v.participants || []).forEach(function (p) { names[p.id] = p.display_name; });
                (function walk(list, parent) {
                    (list || []).forEach(function (e) { flat.push({ e: e, parent: parent }); walk(e.replies, e); });
                })(v.view, null);
            });
            return flat.filter(function (x) { return !x.e.deleted; }).map(function (x) {
                var e = x.e, p = x.parent;
                var atts = e.attachments || (e.attachment ? [e.attachment] : []);
                return {
                    userId: String(e.user_id),
                    created: new Date(e.created_at),
                    text: htmlToText(e.message),
                    topLevel: !p,
                    parentUserId: p ? String(p.user_id) : null,
                    parentName: p ? (names[p.user_id] || 'a classmate') : null,
                    parentStart: p ? htmlToText(p.message).split(/\s+/).slice(0, 20).join(' ') : null,
                    attachments: atts.map(function (f) { return f.display_name || f.filename; })
                };
            });
        });
        entriesCache.catch(function () { entriesCache = null; });
        return entriesCache;
    }

    // One student's posts: initial post (earliest top level post), replies, flags and timeliness.
    function studentPosts(userId, entries, due) {
        var mine = entries.filter(function (e) { return e.userId === String(userId); })
            .sort(function (x, y) { return x.created - y.created; });
        var initial = mine.filter(function (e) { return e.topLevel; })[0] || null;
        var replies = mine.filter(function (e) { return e !== initial; });
        var rec = { initial: initial, replies: replies, any: mine.length > 0, timeliness: 'none', initialFlag: 'NONE FOUND' };
        if (initial && due.initial) {
            var w = timelinessWindows(due.initial), t = initial.created;
            rec.timeliness = t <= w.onTimeEnd ? 'on time' : t <= w.oneDayEnd ? 'one day late' : 'late';
            rec.initialFlag = t <= due.initial ? 'ON TIME' : t <= w.onTimeEnd ? 'ON TIME (before 6am grace)' : 'LATE by ' + howLate(t - due.initial);
        } else if (initial) {
            rec.timeliness = 'on time'; rec.initialFlag = 'no due date set';
        }
        replies.forEach(function (r) {
            r.flag = !due.replies ? '' : r.created <= due.replies ? 'ON TIME' : 'LATE by ' + howLate(r.created - due.replies);
        });
        return rec;
    }

    function timelinessRow(a) {
        return (a.rubric || []).filter(function (c) { return TIMELINESS_MATCH.test(c.description || '') || TIMELINESS_MATCH.test(c.long_description || ''); })[0] || null;
    }

    // Points, rating and row comment for the Timeliness row.
    function timelinessScore(c, rec) {
        var pts, com;
        if (rec.timeliness === 'on time') { pts = maxPts(c); com = 'Initial post was on time.'; }
        else if (rec.timeliness === 'one day late') { pts = Math.min(ONE_DAY_LATE_POINTS, maxPts(c)); com = 'Initial post came in after the Thursday deadline, within the one day late window, so partial timeliness credit was given.'; }
        else if (rec.timeliness === 'late') { pts = 0; com = 'Initial post came in more than one day after the Thursday deadline, so no timeliness credit was given.'; }
        else { pts = 0; com = 'No initial post was found.'; }
        var exact = (c.ratings || []).filter(function (r) { return Number(r.points) === Number(pts); })[0];
        var r = exact || ratingForPts(c, pts);
        return { points: pts, ratingId: r ? r.id : null, comment: com };
    }

    function postsFor(a, userId) {
        var due = dueDates(a);
        return loadEntries(a).then(function (entries) { return studentPosts(userId, entries, due); });
    }

    // ---- Checkpoints (Reply to Topic and Required Replies) ----
    // Canvas does not grade a checkpointed discussion from its rubric, so each checkpoint
    // gets its own grade: the share of its rubric rows earned, times its points.
    function checkpointsOf(a) { return (a.has_sub_assignments && a.checkpoints) ? a.checkpoints : []; }
    function cpLabel(tag) { return tag === 'reply_to_entry' ? 'Required Replies' : 'Reply to Topic'; }
    function rowTag(c) { return TOPIC_ROW_MATCH.test(c.description || '') ? 'reply_to_topic' : 'reply_to_entry'; }
    // pointsById: { criterionId: points }. Returns [{ tag, name, points, possible, note }]
    function checkpointGrades(a, pointsById) {
        var rows = a.rubric || [];
        var all = rows.reduce(function (t, c) { return t + maxPts(c); }, 0);
        var allEarned = rows.reduce(function (t, c) { return t + (Number(pointsById[c.id]) || 0); }, 0);
        return checkpointsOf(a).map(function (cp) {
            var mine = rows.filter(function (c) { return rowTag(c) === cp.tag; });
            var poss = mine.reduce(function (t, c) { return t + maxPts(c); }, 0);
            var earned = mine.reduce(function (t, c) { return t + (Number(pointsById[c.id]) || 0); }, 0);
            var share = poss ? earned / poss : (all ? allEarned / all : 0);
            return { tag: cp.tag, name: cpLabel(cp.tag), possible: cp.points_possible, points: round2(share * (cp.points_possible || 0)),
                note: poss ? '' : 'no rubric rows count toward it, so it uses the whole rubric' };
        });
    }

    // ---- Due Dates box ----
    function toLocalInput(d) {
        if (!d) return '';
        var p = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
    function openDuePanel() {
        if (document.getElementById('seward_due')) return;
        loadAssignment().then(function (a) {
            var due = dueDates(a);
            var panel = document.createElement('div');
            panel.id = 'seward_due';
            panel.style.cssText = 'position:fixed;top:60px;left:50%;transform:translateX(-50%);z-index:100001;background:#fff;' +
                'border:2px solid #0b5394;border-radius:10px;padding:16px 20px;width:380px;font:14px/1.4 sans-serif;color:#222;box-shadow:0 6px 24px rgba(0,0,0,.3)';
            panel.innerHTML = '<div style="font-weight:700;font-size:16px;margin-bottom:4px"></div>' +
                '<div style="color:#555;margin-bottom:10px">Used for the ON TIME and LATE flags and the Timeliness row. ' +
                (due.saved ? 'These dates were saved for this discussion.' : 'Filled in from the Canvas due date. Check them, then Save.') + '</div>' +
                '<label style="font-weight:600">Initial post due (Thursday)</label><input type="datetime-local" id="sd_d1" style="display:block;width:100%;margin:2px 0 8px">' +
                '<label style="font-weight:600">Replies due (Sunday)</label><input type="datetime-local" id="sd_d2" style="display:block;width:100%;margin:2px 0 8px">';
            panel.firstChild.textContent = a.name;
            var d1 = panel.querySelector('#sd_d1'), d2 = panel.querySelector('#sd_d2');
            d1.value = toLocalInput(due.initial); d2.value = toLocalInput(due.replies);
            d1.addEventListener('change', function () { if (d1.value) d2.value = toLocalInput(new Date(new Date(d1.value).getTime() + REPLY_DAYS_AFTER_INITIAL * DAY)); });
            var actions = document.createElement('div');
            actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:6px';
            var cancel = makeBtn('Cancel', '#666');
            cancel.addEventListener('click', function () { panel.remove(); });
            var save = makeBtn('Save', '#0b5394');
            save.addEventListener('click', function () {
                if (!d1.value || !d2.value) { alert('Enter both dates.'); return; }
                localStorage.setItem(dueKey(), JSON.stringify({ initial: new Date(d1.value).toISOString(), replies: new Date(d2.value).toISOString() }));
                panel.remove(); showMsg('Due dates saved for this discussion.'); setTimeout(closeMsg, 2500);
            });
            actions.appendChild(cancel); actions.appendChild(save);
            panel.appendChild(actions);
            document.body.appendChild(panel);
        });
    }

    // =====================================================================
    // ---- Rubric scoring (from the Vista quiz and exam tools) ----
    // =====================================================================
    function maxPts(c) {
        var rs = c.ratings || [];
        return rs.length ? rs.reduce(function (m, r) { return Math.max(m, r.points); }, -Infinity) : (c.points || 0);
    }
    function minRatingOf(c) { return (c.ratings || []).reduce(function (a, b) { return !a || b.points < a.points ? b : a; }, null); }
    function maxRatingOf(c) { return (c.ratings || []).reduce(function (a, b) { return !a || b.points > a.points ? b : a; }, null); }
    function ratingForPts(c, pts) {
        var match = null;
        (c.ratings || []).slice().sort(function (a, b) { return b.points - a.points; }).forEach(function (r) { if (r.points >= pts) match = r; });
        return match;
    }

    function firstNameOf(user) {
        if (!user) return '';
        var sortable = user.sortable_name || '';
        if (sortable.indexOf(',') !== -1) { var g = sortable.split(',')[1].trim().split(/\s+/)[0]; if (g) return g; }
        return ((user.short_name || user.name || '').trim().split(/\s+/)[0]) || '';
    }
    function isWelcome(name) { return /discussion\s*#?\s*0(?!\d)/i.test(name || ''); }
    function isReflection(name) { return /discussion\s*#?\s*4(?!\d)/i.test(name || '') || /course\s+reflection/i.test(name || ''); }
    function overallComment(assignment, mode, user) {
        var n = assignment.name || '';
        var t = mode === 'zero' ? MISSING_COMMENT : isWelcome(n) ? WELCOME_COMMENT : isReflection(n) ? REFLECTION_COMMENT : DISCUSSION_COMMENT;
        t = t.replace(/\{Assignment\}/g, n.trim() || 'discussion');
        var first = firstNameOf(user);
        return first ? t.replace(/\{First\}/g, first) : t.replace(/^\{First\},\n/, '');
    }

    // Same key for "Discussion #1" and "discussion 01"
    function assessKey(name) {
        return String(name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '').replace(/\d+/g, function (n) { return String(parseInt(n, 10)); });
    }

    // Save points, ratings and row comments. mode: 'full', 'zero' or 'scored' (entries keyed by criterion id)
    function saveAssessment(assignment, studentId, mode, entries, posts) {
        var i = ids();
        var params = new URLSearchParams();
        var rubric = assignment.rubric || [];
        var tRow = timelinessRow(assignment);
        var total = 0, possible = 0, ptsById = {};
        var cps = checkpointsOf(assignment);
        params.append('rubric_assessment[assessment_type]', 'grading');
        for (var k = 0; k < rubric.length; k++) {
            var c = rubric[k], pts, rid = null, com = '';
            possible += maxPts(c);
            if (mode === 'scored') {
                var e = entries && entries[c.id];
                if (!e) return Promise.reject(new Error('No score entered for "' + c.description + '". Nothing was saved.'));
                pts = e.points; rid = e.ratingId; com = e.comment || '';
            } else if (mode === 'full' && c === tRow && posts) {
                var ts = timelinessScore(c, posts);
                pts = ts.points; rid = ts.ratingId; com = ts.comment;
            } else {
                var r = mode === 'full' ? maxRatingOf(c) : minRatingOf(c);
                pts = r ? r.points : (mode === 'full' ? maxPts(c) : 0); rid = r ? r.id : null;
            }
            total += Number(pts) || 0;
            ptsById[c.id] = Number(pts) || 0;
            params.append('rubric_assessment[' + c.id + '][points]', pts);
            if (rid) params.append('rubric_assessment[' + c.id + '][rating_id]', rid);
            params.append('rubric_assessment[' + c.id + '][comments]', com);
        }
        // A checkpointed discussion is graded through its two checkpoints, never the parent.
        if (!cps.length && !assignment.use_rubric_for_grading) params.append('submission[posted_grade]', round2(total));
        var cpGrades = cps.length ? checkpointGrades(assignment, ptsById) : [];
        var subUrl = '/api/v1/courses/' + i.course + '/assignments/' + i.assign + '/submissions/' + studentId;
        var put = function (body) {
            return fetch(subUrl, {
                method: 'PUT', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': getCsrfToken() },
                body: body.toString()
            });
        };
        var norm = function (t) { return (t || '').replace(/\s+/g, ' ').trim(); };
        var label = (mode === 'full' ? 'Full credit' : mode === 'zero' ? 'Zero credit' : 'Rubric score') + ' (' + round2(total) + ' of ' + round2(possible) + ')';
        // 1. Save the rubric. 2. Post the overall comment on its own, unless it is already there.
        return getJSON(subUrl + '?include[]=submission_comments&include[]=user').then(function (res) {
            var sub = res.data || {};
            var text = overallComment(assignment, mode, sub.user);
            var already = (sub.submission_comments || []).some(function (cm) { return norm(cm.comment) === norm(text); });
            return put(params).then(function (r) {
                if (!r.ok) throw new Error('Save failed (' + r.status + ')');
                // Fill the Reply to Topic and Required Replies boxes, one after the other.
                return cpGrades.reduce(function (chain, g) {
                    return chain.then(function () {
                        var gp = new URLSearchParams();
                        gp.append('sub_assignment_tag', g.tag);
                        gp.append('submission[posted_grade]', g.points);
                        return put(gp).then(function (gr) {
                            if (!gr.ok) throw new Error('Rubric saved, but the ' + g.name + ' grade was not (status ' + gr.status + '). Enter it by hand: ' + g.points);
                            label += ', ' + g.name + ' ' + g.points + ' of ' + g.possible;
                        });
                    });
                }, Promise.resolve());
            }).then(function () {
                if (already) return label + ', comment was already there';
                var cp = new URLSearchParams();
                cp.append('comment[text_comment]', text);
                if (sub.attempt) cp.append('comment[attempt]', sub.attempt);
                return put(cp).then(function (cr) { return label + (cr.ok ? ', comment posted' : ', COMMENT NOT POSTED (status ' + cr.status + ')'); });
            });
        });
    }

    function gradeAssessment(mode, entries) {
        if (busy) return;
        var i = ids();
        if (!i.student) { showMsg('Open a student in SpeedGrader first.'); setTimeout(closeMsg, 3000); return; }
        busy = true;
        showMsg('Saving, please wait...');
        var assignment;
        loadAssignment()
            .then(function (a) {
                assignment = a;
                if (!(a.rubric || []).length) throw new Error('No rubric found for this discussion.');
                return mode === 'full' ? postsFor(a, i.student) : null;
            })
            .then(function (posts) {
                if (mode === 'zero') {
                    return postsFor(assignment, i.student).then(function (p) {
                        if (p.any && !confirm('This student has posts in the discussion. Give Zero Credit and post the "I did not find your discussion" comment anyway?')) throw new Error('Cancelled. Nothing was saved.');
                        return saveAssessment(assignment, i.student, mode, entries, null);
                    });
                }
                return saveAssessment(assignment, i.student, mode, entries, posts);
            })
            .then(function (label) { reloadSameStudent(i.student, label + ' saved. Click Next when ready.'); })
            .catch(function (e) { console.error(LOG, e); showMsg('ERROR: ' + e.message); busy = false; });
    }

    // ---- Score Rubric panel ----
    function openScorePanel() {
        if (busy || document.getElementById('sq_panel')) return;
        loadAssignment().then(function (a) {
            var rows = a.rubric || [];
            if (!rows.length) { showMsg('ERROR: No rubric found for this discussion.'); setTimeout(closeMsg, 4000); return; }
            var accent = '#b26a00';
            var tRow = timelinessRow(a);
            var maxTotal = rows.reduce(function (t, c) { return t + maxPts(c); }, 0);
            var panel = document.createElement('div');
            panel.id = 'sq_panel';
            panel.style.cssText = 'position:fixed;top:60px;right:16px;width:460px;max-height:82vh;overflow:auto;z-index:2147483647;' +
                'background:#fff;color:#222;border:2px solid ' + accent + ';border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3);font:14px sans-serif;padding:14px';
            var head = document.createElement('div');
            head.style.cssText = 'font-weight:700;font-size:16px;margin-bottom:4px';
            head.textContent = a.name;
            var note = document.createElement('div');
            note.style.cssText = 'color:#555;margin-bottom:10px';
            note.textContent = 'Score each row and add comments (or click Prefill), then click Submit. Nothing is saved until then.' +
                (tRow ? ' The ' + tRow.description + ' row is set from the post times.' : '');
            panel.appendChild(head); panel.appendChild(note);

            var postsEl = document.createElement('div');
            postsEl.style.cssText = 'margin:0 0 8px;padding:6px 8px;background:#f4f6f8;border-radius:4px;font-size:13px';
            postsEl.textContent = 'Reading this student\'s posts...';
            panel.appendChild(postsEl);

            var state = {}, comments = {}, rowBoxes = {};
            var totalEl = document.createElement('div');
            function updateTotal() {
                var t = 0, done = 0, byId = {};
                rows.forEach(function (c) { if (state[c.id]) { t += Number(state[c.id].points) || 0; byId[c.id] = state[c.id].points; done++; } });
                var txt = 'Rubric total: ' + round2(t) + ' / ' + maxTotal + '   (' + done + ' of ' + rows.length + ' rows scored)';
                if (checkpointsOf(a).length) {
                    txt += '\nGrade boxes: ' + checkpointGrades(a, byId).map(function (g) {
                        return g.name + ' ' + g.points + ' / ' + g.possible + (g.note ? ' (' + g.note + ')' : '');
                    }).join(',  ');
                }
                totalEl.textContent = txt;
            }
            rows.forEach(function (c) {
                var box = document.createElement('div');
                box.className = 'sq_row';
                box.style.cssText = 'border-top:1px solid #ddd;padding:8px 0';
                rowBoxes[c.id] = box;
                var title = document.createElement('div');
                title.style.cssText = 'font-weight:600;margin-bottom:6px';
                title.textContent = c.description + ' (' + maxPts(c) + ' pts)';
                box.appendChild(title);
                if (checkpointsOf(a).length) {
                    var cpWrap = document.createElement('div');
                    cpWrap.style.cssText = 'font-size:12px;color:#555;margin:-2px 0 6px';
                    cpWrap.textContent = 'Counts toward ' + cpLabel(rowTag(c));
                    box.appendChild(cpWrap);
                }
                var btnRow = document.createElement('div');
                btnRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center';
                var input = document.createElement('input');
                input.type = 'number'; input.step = 'any'; input.min = '0'; input.max = String(maxPts(c)); input.placeholder = 'pts';
                input.style.cssText = 'width:64px;padding:4px;border:1px solid #999;border-radius:4px';
                var buttons = [];
                function select(rid, pts) {
                    state[c.id] = { points: pts, ratingId: rid };
                    buttons.forEach(function (b) { var on = b.dataset.rid === String(rid); b.style.background = on ? accent : '#f3f3f3'; b.style.color = on ? '#fff' : '#222'; });
                    updateTotal();
                }
                (c.ratings || []).slice().sort(function (x, y) { return y.points - x.points; }).forEach(function (r) {
                    var b = document.createElement('button');
                    b.type = 'button'; b.dataset.rid = r.id; b.textContent = (r.description || 'Rating') + ' (' + r.points + ')';
                    b.style.cssText = 'padding:4px 8px;border:1px solid #bbb;border-radius:4px;background:#f3f3f3;color:#222;cursor:pointer;font-size:12px';
                    b.addEventListener('click', function () { input.value = r.points; select(r.id, r.points); });
                    buttons.push(b); btnRow.appendChild(b);
                });
                input.addEventListener('input', function () {
                    if (input.value === '') { delete state[c.id]; buttons.forEach(function (b) { b.style.background = '#f3f3f3'; b.style.color = '#222'; }); updateTotal(); return; }
                    var pts = parseFloat(input.value); if (isNaN(pts)) return;
                    var r = (c.ratings || []).length ? ratingForPts(c, pts) : null;
                    select(r ? r.id : null, pts);
                });
                box._select = function (rid, pts) { input.value = pts; select(rid, pts); };
                btnRow.appendChild(input);
                box.appendChild(btnRow);
                var ta = document.createElement('textarea');
                ta.placeholder = 'Comment for this criterion (optional)';
                ta.style.cssText = 'display:block;width:100%;box-sizing:border-box;margin-top:6px;min-height:34px;padding:4px;border:1px solid #bbb;border-radius:4px;font:13px sans-serif;resize:vertical';
                ta.addEventListener('input', function () { comments[c.id] = ta.value; });
                box.appendChild(ta);
                panel.appendChild(box);
            });
            totalEl.style.cssText = 'border-top:1px solid #ddd;padding-top:8px;font-weight:600;white-space:pre-wrap';
            panel.appendChild(totalEl); updateTotal();

            // Timeliness row from the post times; runs when the panel opens and again after Prefill.
            var posts = null;
            panel._applyTimeliness = function () {
                if (!tRow || !posts) return;
                var ts = timelinessScore(tRow, posts);
                var box = rowBoxes[tRow.id];
                box._select(ts.ratingId, ts.points);
                var ta = box.querySelector('textarea');
                ta.value = ts.comment; ta.dispatchEvent(new Event('input', { bubbles: true }));
            };
            postsFor(a, ids().student).then(function (p) {
                posts = p;
                var classmate = p.replies.filter(function (r) { return r.parentUserId !== String(ids().student); }).length;
                postsEl.textContent = p.any
                    ? 'Initial post: ' + p.initialFlag + '.  Replies: ' + p.replies.length + ' (' + classmate + ' to classmates' +
                      (p.replies.some(function (r) { return /LATE/.test(r.flag); }) ? ', some late' : '') + ').'
                    : 'No posts found for this student. Zero Credit posts the "I did not find your discussion" comment.';
                panel._applyTimeliness();
            }).catch(function (e) { postsEl.textContent = 'Could not read the posts: ' + e.message; });

            var actions = document.createElement('div');
            actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px';
            var cancel = makeBtn('Cancel', '#777');
            cancel.addEventListener('click', function () { panel.remove(); });
            var submit = makeBtn('Submit', accent);
            submit.addEventListener('click', function () {
                var missing = rows.filter(function (c) { return !state[c.id]; });
                if (missing.length) { alert('Please score every row before submitting. Still blank: ' + missing.map(function (c) { return c.description; }).join(', ')); return; }
                rows.forEach(function (c) { state[c.id].comment = (comments[c.id] || '').trim(); });
                panel.remove();
                gradeAssessment('scored', state);
            });
            actions.appendChild(cancel); actions.appendChild(submit);
            panel.appendChild(actions);

            function headButton(id, text, color, fn) {
                var b = makeBtn(text, color); b.id = id;
                b.style.cssText += ';float:right;margin-left:6px;padding:4px 12px';
                b.addEventListener('click', fn); return b;
            }
            head.appendChild(headButton('sq_prefill_btn', 'Prefill', '#1e7b34', function () { prefillStudent(panel, a); }));
            head.appendChild(headButton('sq_scores_btn', 'Scores', '#5b2a86', function () { toggleScoresBox(panel, a); }));
            document.body.appendChild(panel);
        }).catch(function (e) { showMsg('ERROR: ' + e.message); });
    }

    // ---- Saved scores ----
    // Kept in this browser (localStorage on the Canvas site), split by discussion:
    //   { "DISCUSSION1": { userId: student }, ... }
    // A student is { n: name, t: expected total, p: [points for each rubric row], c: [comment for each rubric row] }.
    var STORE_KEY = 'sewardCindyPrefillScores';
    function loadStore() { try { var s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); return (s && typeof s === 'object') ? s : {}; } catch (e) { return {}; } }
    function saveStore(s) { localStorage.setItem(STORE_KEY, JSON.stringify(s)); }

    // Row comments are only about that criterion. Removes a closing such as
    // "Please review the rubric..." and a signature if Claude added them,
    // since the overall comment is posted separately.
    function cleanRowComment(t) {
        var lines = String(t || '').replace(/\r/g, '').split('\n');
        while (lines.length && /^\s*(cindy|matthew)?\s*$/i.test(lines[lines.length - 1])) lines.pop();
        return lines.join('\n').replace(/\s*Please review the rubric[^\n]*$/i, '').trim();
    }

    function parseLoose(text) {
        var t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
        try { return JSON.parse(t); } catch (e) {}
        var x = t.indexOf('{'), y = t.lastIndexOf('}');
        if (x >= 0 && y > x) return JSON.parse(t.slice(x, y + 1));
        throw new Error('not JSON');
    }

    function importScores(text) {
        var data;
        try { data = parseLoose(text); } catch (e) { return { ok: false, msg: 'That is not a scores file (could not read it).' }; }
        var key = assessKey(data.assessment);
        if (!key) return { ok: false, msg: 'The file does not say which discussion it is for ("assessment").' };
        var students = data.students || {};
        var list = Object.keys(students);
        if (!list.length) return { ok: false, msg: 'The file has no students in it.' };
        var bad = list.filter(function (id) { var x = students[id]; return !x || !Array.isArray(x.p) || (x.c && !Array.isArray(x.c)); });
        if (bad.length) return { ok: false, msg: 'Some entries are incomplete (IDs ' + bad.join(', ') + '). Nothing was loaded.' };
        var store = loadStore();
        store[key] = store[key] || {};
        var added = 0, replaced = 0;
        list.forEach(function (id) { if (store[key][id]) replaced++; else added++; store[key][id] = students[id]; });
        saveStore(store);
        return { ok: true, key: key, msg: data.assessment + ': ' + added + ' added, ' + replaced + ' updated. ' + Object.keys(store[key]).length + ' students saved.' };
    }

    function setNote(panel, text, ok) {
        var n = panel.querySelector('#sq_note');
        if (!n) { n = document.createElement('div'); n.id = 'sq_note'; n.style.cssText = 'margin:0 0 10px;padding:6px 8px;border-radius:4px;font-weight:600'; panel.insertBefore(n, panel.children[2] || null); }
        n.style.background = ok ? '#E6F2EC' : '#FBE9EA';
        n.style.color = ok ? '#1D6B45' : '#B4272B';
        n.textContent = text;
    }

    function nameKey(n) {
        var w = String(n || '').toLowerCase().replace(/[^a-z\s'-]/g, ' ').split(/\s+/).filter(Boolean);
        return w.length ? w[0] + ' ' + w[w.length - 1] : '';
    }
    function currentStudentName() {
        var o = document.querySelector('#students_selectmenu option:checked');
        var t = o ? o.textContent : '';
        if (!t) { var el = document.querySelector('.ui-selectmenu-status, #students_selectmenu-button .ui-selectmenu-status'); t = el ? el.textContent : ''; }
        return (t || '').trim();
    }

    function prefillStudent(panel, a) {
        var key = assessKey(a.name);
        var sid = ids().student;
        var hidden = document.querySelector('#students_selectmenu option:checked');
        if (!sid && hidden) sid = hidden.value;
        if (!sid) { setNote(panel, 'Could not find the student ID.', false); return; }
        var batch = loadStore()[key] || {};
        var st = batch[sid], byName = false;
        if (!st) {
            var nk = nameKey(currentStudentName());
            var hits = nk ? Object.keys(batch).filter(function (id) { var n = String(batch[id].n || ''); return nameKey(n) === nk || nameKey(n.split(',').reverse().join(' ')) === nk; }) : [];
            if (hits.length === 1) { st = batch[hits[0]]; byName = true; }
        }
        if (!st) { setNote(panel, 'No saved scores for this student (ID ' + sid + '). Load the scores file, or score this one by hand.', false); return; }
        var boxes = Array.prototype.slice.call(panel.querySelectorAll('.sq_row'));
        if (boxes.length !== st.p.length) { setNote(panel, 'Found ' + boxes.length + ' rubric rows, but the file has ' + st.p.length + ' scores for this student. Nothing was filled.', false); return; }
        var misses = [];
        boxes.forEach(function (box, k) {
            var title = box.firstElementChild.textContent.trim();
            var max = parseFloat((/\(([\d.]+) pts\)\s*$/.exec(title) || [])[1]) || 0;
            var want = '(' + st.p[k] + ')';
            var b = Array.prototype.filter.call(box.querySelectorAll('button'), function (x) { return x.textContent.trim().slice(-want.length) === want; })[0];
            var input = box.querySelector('input');
            if (b) b.click();
            else if (input && !isNaN(parseFloat(st.p[k])) && st.p[k] >= 0 && st.p[k] <= max) { input.value = st.p[k]; input.dispatchEvent(new Event('input', { bubbles: true })); }
            else misses.push(title);
            var ta = box.querySelector('textarea');
            if (ta) { ta.value = (st.c && st.c[k]) ? cleanRowComment(st.c[k]) : ''; ta.dispatchEvent(new Event('input', { bubbles: true })); }
        });
        if (panel._applyTimeliness) panel._applyTimeliness();
        var total = round2(st.p.reduce(function (x, y) { return x + (Number(y) || 0); }, 0));
        if (misses.length) setNote(panel, 'Filled ' + (st.n || 'this student') + ', but could not set: ' + misses.join('; ') + '. Set these by hand.', false);
        else setNote(panel, 'Prefilled ' + (st.n || 'this student') + (byName ? ' (matched by name)' : '') + '. File total ' + total +
            (st.t != null && Number(st.t) !== total ? ', but the file says ' + st.t + ': check it' : '') + '. Timeliness set from the post times. Review, then Submit.', st.t == null || Number(st.t) === total);
    }

    function toggleScoresBox(panel, a) {
        var key = assessKey(a.name);
        var box = panel.querySelector('#sq_scores_box');
        if (box) { box.remove(); return; }
        box = document.createElement('div');
        box.id = 'sq_scores_box';
        box.style.cssText = 'margin:0 0 10px;padding:10px;border:2px dashed #1e7b34;border-radius:6px;background:#F7FBF9';
        var count = document.createElement('div');
        count.style.cssText = 'font-weight:600;margin-bottom:8px';
        function setCount() { count.textContent = 'Saved in this browser for ' + a.name + ': ' + Object.keys(loadStore()[key] || {}).length + ' students. Drop a scores file here, choose one, or paste it.'; }
        setCount(); box.appendChild(count);
        var status = document.createElement('div');
        status.style.cssText = 'margin-top:8px;font-weight:600';
        function report(r) {
            if (r.ok && r.key !== key) r = { ok: false, msg: r.msg + ' That file is for a different discussion than this one.' };
            status.style.color = r.ok ? '#1D6B45' : '#B4272B'; status.textContent = r.msg; setCount();
        }
        function readFiles(files) {
            Array.prototype.forEach.call(files, function (f) { var rd = new FileReader(); rd.onload = function () { report(importScores(rd.result)); }; rd.readAsText(f); });
        }
        var file = document.createElement('input');
        file.type = 'file'; file.accept = '.json,.txt,application/json,text/plain'; file.multiple = true;
        file.style.cssText = 'display:block;margin-bottom:8px';
        file.addEventListener('change', function () { readFiles(file.files); file.value = ''; });
        box.appendChild(file);
        var paste = document.createElement('textarea');
        paste.placeholder = 'Or paste the scores here';
        paste.style.cssText = 'width:100%;height:60px;box-sizing:border-box;font:12px monospace';
        box.appendChild(paste);
        var acts = document.createElement('div');
        acts.style.cssText = 'display:flex;gap:6px;margin-top:6px';
        var load = makeBtn('Load Pasted', '#1e7b34'); load.style.cssText += ';padding:4px 10px;font-size:12px';
        load.addEventListener('click', function () { if (paste.value.trim()) { report(importScores(paste.value)); paste.value = ''; } });
        var clear = makeBtn('Clear saved scores', '#b3261e'); clear.style.cssText += ';padding:4px 10px;font-size:12px';
        clear.addEventListener('click', function () {
            if (!confirm('Remove all saved scores for ' + a.name + ' from this browser? Grades already saved in Canvas are not affected.')) return;
            var st = loadStore(); delete st[key]; saveStore(st); report({ ok: true, key: key, msg: 'Saved scores cleared.' });
        });
        acts.appendChild(load); acts.appendChild(clear);
        box.appendChild(acts); box.appendChild(status);
        ['dragenter', 'dragover'].forEach(function (ev) { box.addEventListener(ev, function (e) { e.preventDefault(); box.style.background = '#E6F2EC'; }); });
        box.addEventListener('dragleave', function () { box.style.background = '#F7FBF9'; });
        box.addEventListener('drop', function (e) { e.preventDefault(); box.style.background = '#F7FBF9'; if (e.dataTransfer && e.dataTransfer.files.length) readFiles(e.dataTransfer.files); });
        panel.insertBefore(box, panel.children[2] || null);
    }

    // ---- Export for Claude: rubric plus every student's posts ----
    function exportForClaude() {
        showMsg('Building the export for Claude...');
        loadAssignment().then(function (a) {
            return Promise.all([a, loadSubmissions(), loadTopic(a), loadEntries(a)]);
        }).then(function (res) {
            var a = res[0], subs = res[1], topic = res[2], entries = res[3], rows = a.rubric || [];
            if (!rows.length) throw new Error('No rubric found for this discussion.');
            var due = dueDates(a);
            if (!due.initial) throw new Error('No due date found. Click Due Dates and enter them first.');
            var tRow = timelinessRow(a);
            var people = subs.slice().sort(function (x, y) { return (x.user.sortable_name || '').localeCompare(y.user.sortable_name || ''); })
                .map(function (s) { return { sub: s, posts: studentPosts(s.user_id, entries, due) }; });
            var posted = people.filter(function (p) { return p.posts.any && !p.sub.excused; });
            var none = people.filter(function (p) { return !p.posts.any && !p.sub.excused; });
            var fname = a.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_scores.json';

            var L = [];
            L.push('# ' + a.name + ': export for Claude', 'Exported: ' + new Date().toLocaleString(),
                'Initial post due: ' + fmt(due.initial), 'Replies due: ' + fmt(due.replies), '');
            if (isWelcome(a.name)) L.push('This is the first discussion of the course. The script posts a welcome note as the overall comment.', '');
            if (isReflection(a.name)) L.push('This is the final course reflection. The script posts a thank you and best of luck note as the overall comment.', '');

            L.push('## Rubric', 'Score every row, in this order. Each score must be one of the listed points, or a number from 0 up to the row maximum.', '');
            rows.forEach(function (c, k) {
                var rs = (c.ratings || []).slice().sort(function (x, y) { return y.points - x.points; })
                    .map(function (r) { return (r.description || 'Rating') + ' = ' + r.points + (r.long_description ? ' (' + r.long_description.replace(/\s+/g, ' ').trim() + ')' : ''); });
                L.push((k + 1) + '. ' + c.description + ' (' + maxPts(c) + ' pts)' + (c.long_description ? ': ' + c.long_description.replace(/\s+/g, ' ').trim() : '') +
                    (c === tRow ? '  [SET BY THE SCRIPT from the post times: use the Timeliness score listed for each student]' : ''));
                if (rs.length) L.push('   Ratings: ' + rs.join('; '));
            });

            L.push('', '## Discussion prompt', '', htmlToText(topic.message) || '(no prompt text)', '');

            L.push('## Students who posted', 'Canvas user ID, then name.', '');
            posted.forEach(function (p) { L.push('* ' + p.sub.user_id + ': ' + (p.sub.user.sortable_name || p.sub.user.name)); });
            if (none.length) L.push('', 'No posts (do not include): ' + none.map(function (p) { return p.sub.user.sortable_name || p.sub.user.name; }).join('; '));

            L.push('', '## Posts');
            posted.forEach(function (p) {
                var u = p.sub.user, r = p.posts;
                var mineId = String(p.sub.user_id);
                var classmate = r.replies.filter(function (x) { return x.parentUserId !== mineId; }).length;
                L.push('', '### ' + p.sub.user_id + ': ' + (u.sortable_name || u.name));
                L.push('Initial post: ' + r.initialFlag + '. Replies to classmates: ' + classmate + '. Replies in own thread: ' + (r.replies.length - classmate) + '.');
                if (tRow) L.push('Timeliness score: ' + timelinessScore(tRow, r).points);
                if (r.initial) {
                    L.push('', '#### Initial post (' + fmt(r.initial.created) + ', ' + r.initialFlag + ', ' + wordCount(r.initial.text) + ' words)');
                    if (r.initial.attachments.length) L.push('Attachments: ' + r.initial.attachments.join(', '));
                    L.push('', r.initial.text);
                }
                r.replies.forEach(function (x, k) {
                    var to = x.parentUserId === mineId ? 'in own thread' : 'to ' + x.parentName;
                    L.push('', '#### Reply ' + (k + 1) + ' ' + to + ' (' + fmt(x.created) + ', ' + x.flag + ', ' + wordCount(x.text) + ' words)');
                    if (x.parentStart) L.push('Replying to a post that begins: "' + x.parentStart + '..."');
                    if (x.attachments.length) L.push('Attachments: ' + x.attachments.join(', '));
                    L.push('', x.text);
                });
            });

            L.push('', '## Instructions for Claude', 'Grade every student listed under "Students who posted" from their posts, using the rubric and the discussion prompt.',
                'Judge the initial post on how well it answers the prompt, and the replies on how well they engage with classmates\' ideas.',
                (tRow ? 'For the ' + tRow.description + ' row, use the Timeliness score listed for that student and leave its comment empty; the script sets this row itself.' : 'Late posts are flagged in the export; mention lateness in a row comment only where the rubric asks for it.'),
                'For each row, write a short comment for the student (one or two sentences) on what was done well and what to improve. For full marks, a brief note such as "Thorough and well supported." is fine.',
                'Row comments are only about that criterion: no greeting, no closing such as "Please review the rubric", and no signature. The script posts the overall comment to the student separately.',
                'Do not use "we". Do not use dashes of any kind.',
                'Return a downloadable file named "' + fname + '", in exactly this shape:', '```json');
            L.push(JSON.stringify({ assessment: a.name, students: { '123456': { n: 'Last, First', t: rows.reduce(function (t, c) { return t + maxPts(c); }, 0),
                p: rows.map(maxPts), c: rows.map(function (c, k) { return c === tRow ? '' : 'Comment for row ' + (k + 1) + '.'; }) } } }, null, 2), '```');
            L.push('* Keys under "students" are the Canvas user IDs listed above.', '* "p" and "c" each have exactly ' + rows.length + ' entries, in rubric order.',
                '* "t" is the sum of "p".', '* Keep "assessment" exactly as "' + a.name + '".',
                'After the file, list any student you were unsure about and why.');

            var link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([L.join('\n')], { type: 'text/markdown' }));
            link.download = a.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') + '_for_Claude.md';
            document.body.appendChild(link); link.click();
            setTimeout(function () { URL.revokeObjectURL(link.href); link.remove(); }, 1500);
            showMsg('Export downloaded: ' + posted.length + ' students who posted, ' + none.length + ' with no posts.' +
                (due.saved ? '' : '\nDue dates came from Canvas (initial ' + fmt(due.initial) + '). Click Due Dates if they are wrong.'));
            setTimeout(closeMsg, due.saved ? 3000 : 7000);
        }).catch(function (e) { showMsg('ERROR: ' + e.message); });
    }

    // ---- Export rubric scores ----
    function csvCell(v) {
        var s = v === null || v === undefined ? '' : String(v);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }

    function exportRubric() {
        if (busy) return;
        busy = true;
        showMsg('Building the rubric export...');
        Promise.all([loadAssignment(), loadSubmissions()]).then(function (res) {
            var a = res[0], subs = res[1], rubric = a.rubric || [];
            var head = ['Student Name', 'Student ID', 'SIS User ID', 'SIS Login ID'];
            rubric.forEach(function (c) { head.push(c.description + ' (' + c.points + ')'); });
            head.push('Rubric Total', 'Canvas Score', 'Excused');
            var lines = [head.map(csvCell).join(',')];
            subs.sort(function (x, y) { return (x.user.sortable_name || '').localeCompare(y.user.sortable_name || ''); })
                .forEach(function (s) {
                    var ra = s.rubric_assessment || {};
                    var row = [s.user.sortable_name || s.user.name, s.user_id, s.user.sis_user_id || '', s.user.login_id || ''];
                    var total = 0, any = false;
                    rubric.forEach(function (c) {
                        var p = ra[c.id] && ra[c.id].points;
                        if (p !== undefined && p !== null) { total += p; any = true; }
                        row.push(p === undefined ? '' : p);
                    });
                    row.push(any ? round2(total) : '', s.score === null || s.score === undefined ? '' : s.score, s.excused ? 'Yes' : '');
                    lines.push(row.map(csvCell).join(','));
                });
            var link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' }));
            link.download = (a.name || 'discussion').replace(/[^A-Za-z0-9 _.]/g, '').trim() + ' rubric scores.csv';
            document.body.appendChild(link); link.click(); link.remove();
            showMsg('Export downloaded (' + subs.length + ' students).');
            setTimeout(closeMsg, 3000);
            busy = false;
        }).catch(function (e) { console.error(LOG, e); showMsg('ERROR: ' + e.message); busy = false; });
    }

    // ---- Toolbar ----
    function makeBtn(text, color) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.style.cssText = 'background:' + color + ';color:#fff;border:none;border-radius:5px;padding:6px 12px;' +
            'font:600 13px sans-serif;cursor:pointer;white-space:nowrap';
        return b;
    }

    function buildToolbar() {
        if (document.getElementById(TOOLBAR_ID)) return true;
        if (!document.body) return false;
        var bar = document.createElement('div');
        bar.id = TOOLBAR_ID;
        bar.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap';
        [
            ['Full Credit', '#1e7b34', function () { gradeAssessment('full'); }],
            ['Score Rubric', '#b26a00', openScorePanel],
            ['Zero Credit', '#b3261e', function () { gradeAssessment('zero'); }],
            ['Due Dates', '#555555', openDuePanel],
            ['Export for Claude', '#5b2a86', exportForClaude],
            ['Export Rubric Scores', '#0b5394', exportRubric]
        ].forEach(function (s) {
            var b = makeBtn(s[0], s[1]);
            b.addEventListener('click', s[2]);
            bar.appendChild(b);
        });
        var statsEl = document.querySelector('[data-testid="graded-students-count"]');
        var holder = statsEl ? statsEl.closest('[class*="flex-flex"]') : null;
        if (holder && holder.parentNode) {
            bar.style.margin = '0 12px';
            holder.parentNode.insertBefore(bar, holder);
        } else {
            bar.style.cssText += ';position:fixed;bottom:14px;left:50%;transform:translateX(-50%);z-index:99999;' +
                'background:rgba(255,255,255,.95);padding:8px 10px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.25)';
            document.body.appendChild(bar);
        }
        return true;
    }

    // ---- Hide other rubric toolbars on discussions ----
    var OTHER_LABELS = ['Full Credit', 'Zero Credit', 'Export Rubric Scores'];
    function hideOtherToolbars() {
        var mine = document.getElementById(TOOLBAR_ID);
        document.querySelectorAll('button').forEach(function (b) {
            if (mine && mine.contains(b)) return;
            if (b.closest('#sq_panel, #seward_due')) return;
            if (OTHER_LABELS.indexOf((b.textContent || '').trim()) === -1) return;
            var bar = b.parentElement;
            if (bar && bar.style.display !== 'none') {
                bar.style.display = 'none';
                bar.setAttribute('data-hidden-by', TOOLBAR_ID);
            }
        });
    }

    // ---- Start: graded discussions only ----
    loadAssignment().then(function (a) {
        if (!isDiscussion(a)) { console.log(LOG, 'Not a graded discussion, toolbar not shown:', a.name); return; }
        var tries = 0, flashed = false;
        setInterval(function () {
            tries++;
            hideOtherToolbars();
            var anchorReady = document.querySelector('[data-testid="graded-students-count"]');
            if ((anchorReady || tries > 20) && buildToolbar() && !flashed) {
                flashed = true;
                flashAfterReload();
            }
        }, 500);
    }).catch(function (e) { console.error(LOG, 'Could not load the assignment', e); });
})();