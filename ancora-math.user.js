// ==UserScript==
// @name         Rubric Toolbar (ANCORA Math)
// @namespace    https://github.com/mschurmann1
// @description  Full Credit, One Response, No Response, One Response Late, No Response Late, and Same Day buttons for the Learning Unit Discussion Questions. Opens a panel with the Discussion Forum Rubric and comments filled in (First Post comment left blank). Nothing saves until Submit.
// @match        https://*/courses/*/gradebook/speed_grader*
// @grant        none
// @run-at       document-idle
// @version      2.1.0
// @downloadURL  https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/ancora-math.user.js
// @updateURL    https://mschurmann1.github.io/Cindy_Tampermonkey_Scripts/ancora-math.user.js
// ==/UserScript==

(function() {
    'use strict';

    console.log('[ANCORA] Script started on:', window.location.href);

    function getStudentId() {
        var fromSelect = document.querySelector('#students_selectmenu option:checked');
        if (fromSelect && fromSelect.value) return fromSelect.value;
        var m = window.location.search.match(/student_id=([0-9]+)/);
        if (m) return m[1];
        var h = decodeURIComponent(window.location.hash || '').match(/student_id"?\s*[:=]\s*"?([0-9]+)/);
        if (h) return h[1];
        return null;
    }

    function getCsrfToken() {
        var match = document.cookie.match(/(_csrf_token|csrfToken)=([^;]+)/);
        return match ? decodeURIComponent(match[2]) : '';
    }

    function csvEncode(s) {
        s = String(s == null ? '' : s);
        if (s.includes('"') || s.includes(',') || s.includes('\n')) return '"' + s.replace(/"/g, '""') + '"';
        return s;
    }

    function getAllPages(url, callback) {
        var results = [];
        function getPage(u) {
            fetch(u).then(function(r) {
                var link = r.headers.get('link') || '';
                var nextMatch = link.split(',').find(function(l){ return l.includes('rel="next"'); });
                var nextUrl = nextMatch ? nextMatch.split(';')[0].trim().slice(1,-1) : null;
                r.json().then(function(data) {
                    results = results.concat(data);
                    if (nextUrl) getPage(nextUrl); else callback(results);
                });
            });
        }
        getPage(url);
    }

    // ---- Shared status dialog ----
    var dialog = document.createElement('div');
    dialog.id = 'ancora_toolbar_dialog';
    document.body.appendChild(dialog);

    function showMsg(text) {
        dialog.innerHTML = '<p style="font-family:sans-serif;padding:10px">' + text + '</p>';
        if (typeof $ !== 'undefined') {
            try { $(dialog).dialog({ buttons: {}, width: 400 }); } catch(e) {}
        }
    }
    function closeMsg() {
        try { if (typeof $ !== 'undefined') $(dialog).dialog('close'); } catch(e) {}
    }

    // ---- Short message that fades on its own, so grading is not interrupted ----
    function toast(text) {
        var t = document.createElement('div');
        t.textContent = text;
        t.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#1D6B45;color:#fff;padding:8px 16px;border-radius:6px;font:14px sans-serif;box-shadow:0 2px 6px rgba(0,0,0,0.25);transition:opacity .4s;';
        document.body.appendChild(t);
        setTimeout(function() { t.style.opacity = '0'; }, 1600);
        setTimeout(function() { t.remove(); }, 2100);
    }

    // ---- Reload SpeedGrader pinned to the current student ----
    // Putting student_id in the URL keeps Canvas on this student after the reload,
    // so the student order is not reset and the Next button continues from here.
    var FLASH_KEY = 'ancoraToolbarFlash';
    function reloadSameStudent(studentId, message) {
        try { sessionStorage.setItem(FLASH_KEY, message); } catch(e) {}
        var url = new URL(window.location.href);
        url.searchParams.set('student_id', studentId);
        if (url.href === window.location.href) {
            window.location.reload();
        } else {
            window.location.replace(url.href);
        }
    }

    // After the reload, show the saved message once
    try {
        var flash = sessionStorage.getItem(FLASH_KEY);
        if (flash) {
            sessionStorage.removeItem(FLASH_KEY);
            setTimeout(function() { toast(flash); }, 1500);
        }
    } catch(e) {}

    // =====================================================================
    // SETTINGS AND COMMENTS
    // =====================================================================
    // Signature added at the end of every general comment
    var SIGNATURE = 'Professor Roberts';

    // Rubric rows, found by name
    var ROWS = {
        timeliness: /timeliness/i,
        frequency:  /frequency/i,
        first:      /first\s*post/i,
        second:     /second\s*post/i,
        third:      /third\s*post/i
    };

    // For each Learning Unit and button:
    //   rows:    for each row, the rating ('full' = top rating, 'partial' = Partial Marks, 'low' = Low Marks, 'none' = No Marks) and the row comment
    //   general: the general comment. The student's first name and the signature are added automatically.
    // The unit is chosen from the Learning Unit number in the assignment title.
    var UNITS = {
        "1": {
            "full": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "full",
                        "Excellent posting on at least 3 different days. It is always good to spread out the material for retaining and repetition of your classmates’ posts."
                    ],
                    "first": [
                        "full",
                        "Great work connecting ratios, rates, and proportions to your own weekly schedule. Writing your ALEKS time compared to your TV, movie, or internet time as a ratio is a practical way to see where your hours actually go. Your thinking on how the rate of change would shift with three fewer shows highlights how small adjustments can free up meaningful study time. As you plan your hours for this course, try to spread them across the week, since shorter, regular sessions help you retain the material better than one long session."
                    ],
                    "second": [
                        "full",
                        "Thank you for engaging with your classmate’s post. Seeing how others balance their study time with everything else in their week is a great way to reflect on your own ratios and pick up new ideas for managing your schedule."
                    ],
                    "third": [
                        "full",
                        "I appreciate this second response to a classmate. Reading another student’s ratios and rates of change gives you extra practice interpreting proportional relationships, and your feedback helps build a supportive learning community."
                    ]
                },
                "general": "Thank you for completing Learning Unit 1 Discussion on Ratios and Proportions. Ratios and proportions are crucial in many fields because they provide a clear, quantitative way to describe relationships between different quantities.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "one": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "partial",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Great work connecting ratios, rates, and proportions to your own weekly schedule. Writing your ALEKS time compared to your TV, movie, or internet time as a ratio is a practical way to see where your hours actually go. Your thinking on how the rate of change would shift with three fewer shows highlights how small adjustments can free up meaningful study time. As you plan your hours for this course, try to spread them across the week, since shorter, regular sessions help you retain the material better than one long session."
                    ],
                    "second": [
                        "full",
                        "Thank you for engaging with your classmate’s post. Seeing how others balance their study time with everything else in their week is a great way to reflect on your own ratios and pick up new ideas for managing your schedule."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 1 Discussion on Ratios and Proportions. Ratios and proportions are crucial in many fields because they provide a clear, quantitative way to describe relationships between different quantities.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "none": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "low",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Great work connecting ratios, rates, and proportions to your own weekly schedule. Writing your ALEKS time compared to your TV, movie, or internet time as a ratio is a practical way to see where your hours actually go. Your thinking on how the rate of change would shift with three fewer shows highlights how small adjustments can free up meaningful study time. As you plan your hours for this course, try to spread them across the week, since shorter, regular sessions help you retain the material better than one long session."
                    ],
                    "second": [
                        "none",
                        "You were missing the first response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 1 Discussion on Ratios and Proportions. Ratios and proportions are crucial in many fields because they provide a clear, quantitative way to describe relationships between different quantities.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            }
        },
        "2": {
            "full": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "full",
                        "Excellent posting on at least 3 different days. It is always good to spread out the material for retaining and repetition of your classmates’ posts."
                    ],
                    "first": [
                        "full",
                        "Great job researching your three landmarks and sharing both the U.S. and metric measurements. Showing how you completed each conversion makes your work easy for classmates to follow and reinforces the conversion factors you practiced this unit. Landmarks are a fun way to appreciate just how large these structures really are, and converting them builds a sense of scale in both systems. Keep labeling your units at every step, since that is the best way to catch errors in a conversion."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Reviewing someone else’s landmarks and conversions is a great way to check your own understanding of the metric system while learning some interesting facts about places around the world."
                    ],
                    "third": [
                        "full",
                        "I appreciate this second response to a classmate. Comparing the landmarks and units your classmates chose shows how often measurement appears in everyday life and travel."
                    ]
                },
                "general": "Thank you for completing Learning Unit 2 Discussion on Measurement. Even though the metric system is not commonly used in the United States, it is the standard in most other countries and in science, where it helps ensure precision.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "one": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "partial",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Great job researching your three landmarks and sharing both the U.S. and metric measurements. Showing how you completed each conversion makes your work easy for classmates to follow and reinforces the conversion factors you practiced this unit. Landmarks are a fun way to appreciate just how large these structures really are, and converting them builds a sense of scale in both systems. Keep labeling your units at every step, since that is the best way to catch errors in a conversion."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Reviewing someone else’s landmarks and conversions is a great way to check your own understanding of the metric system while learning some interesting facts about places around the world."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 2 Discussion on Measurement. Even though the metric system is not commonly used in the United States, it is the standard in most other countries and in science, where it helps ensure precision.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "none": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "low",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Great job researching your three landmarks and sharing both the U.S. and metric measurements. Showing how you completed each conversion makes your work easy for classmates to follow and reinforces the conversion factors you practiced this unit. Landmarks are a fun way to appreciate just how large these structures really are, and converting them builds a sense of scale in both systems. Keep labeling your units at every step, since that is the best way to catch errors in a conversion."
                    ],
                    "second": [
                        "none",
                        "You were missing the first response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 2 Discussion on Measurement. Even though the metric system is not commonly used in the United States, it is the standard in most other countries and in science, where it helps ensure precision.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            }
        },
        "3": {
            "full": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "full",
                        "Excellent posting on at least 3 different days. It is always good to spread out the material for retaining and repetition of your classmates’ posts."
                    ],
                    "first": [
                        "full",
                        "I appreciate your reflection on the geometry concepts that felt clear this week and the ones that still need more practice. Being honest about where you need support is the first step toward mastering it, so be sure to use the practice videos in the announcements and reach out with any questions. I also enjoyed reading how geometry connects to your major and future career. Whether it is measuring a space, designing a product, or interpreting an image, geometry shows up in more places than most people expect."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Reading how geometry applies to other majors and careers broadens your own view of where these concepts are used, and sharing tips on difficult topics helps everyone learn."
                    ],
                    "third": [
                        "full",
                        "I appreciate this second response to a classmate. Supporting peers on concepts they found challenging, or learning from how they approached a problem, is one of the best ways to strengthen your own geometry skills."
                    ]
                },
                "general": "Thank you for completing Learning Unit 3 Discussion on Geometry. Geometry is all around you, from architecture and construction to product packaging and business charts. It is used in the medical field for imaging and for designing prosthetic limbs, and even in the kitchen, where you work with volume when measuring ingredients and surface area when icing a cake!\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "one": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "partial",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "I appreciate your reflection on the geometry concepts that felt clear this week and the ones that still need more practice. Being honest about where you need support is the first step toward mastering it, so be sure to use the practice videos in the announcements and reach out with any questions. I also enjoyed reading how geometry connects to your major and future career. Whether it is measuring a space, designing a product, or interpreting an image, geometry shows up in more places than most people expect."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Reading how geometry applies to other majors and careers broadens your own view of where these concepts are used, and sharing tips on difficult topics helps everyone learn."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 3 Discussion on Geometry. Geometry is all around you, from architecture and construction to product packaging and business charts. It is used in the medical field for imaging and for designing prosthetic limbs, and even in the kitchen, where you work with volume when measuring ingredients and surface area when icing a cake!\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "none": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "low",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "I appreciate your reflection on the geometry concepts that felt clear this week and the ones that still need more practice. Being honest about where you need support is the first step toward mastering it, so be sure to use the practice videos in the announcements and reach out with any questions. I also enjoyed reading how geometry connects to your major and future career. Whether it is measuring a space, designing a product, or interpreting an image, geometry shows up in more places than most people expect."
                    ],
                    "second": [
                        "none",
                        "You were missing the first response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 3 Discussion on Geometry. Geometry is all around you, from architecture and construction to product packaging and business charts. It is used in the medical field for imaging and for designing prosthetic limbs, and even in the kitchen, where you work with volume when measuring ingredients and surface area when icing a cake!\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            }
        },
        "4": {
            "full": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "full",
                        "Excellent posting on at least 3 different days. It is always good to spread out the material for retaining and repetition of your classmates’ posts."
                    ],
                    "first": [
                        "full",
                        "Good to read your discussion on mean, median, and mode. A quick way to remember them: the mean is the average, the median is the middle, and the mode is the most frequent value. Naming the concept that has been most difficult so far, along with the tools that might help, shows real ownership of your learning, and ALEKS explanations, course videos, and tutoring are all great resources. I also appreciated your thoughts on how these measures apply to your career, since knowing which one best represents a set of data helps you make sound decisions."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Seeing which statistics concepts others find challenging, and the strategies they use, can give you new tools for your own studying."
                    ],
                    "third": [
                        "full",
                        "I appreciate this second response to a classmate. Discussing how mean, median, and mode apply in different careers shows how widely statistics is used to summarize information and support decisions."
                    ]
                },
                "general": "Thank you for completing Learning Unit 4 Discussion on Introduction to Statistics. Statistics are all around you, and understanding the statistics presented to you is essential for making informed decisions.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "one": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "partial",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Good to read your discussion on mean, median, and mode. A quick way to remember them: the mean is the average, the median is the middle, and the mode is the most frequent value. Naming the concept that has been most difficult so far, along with the tools that might help, shows real ownership of your learning, and ALEKS explanations, course videos, and tutoring are all great resources. I also appreciated your thoughts on how these measures apply to your career, since knowing which one best represents a set of data helps you make sound decisions."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Seeing which statistics concepts others find challenging, and the strategies they use, can give you new tools for your own studying."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 4 Discussion on Introduction to Statistics. Statistics are all around you, and understanding the statistics presented to you is essential for making informed decisions.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            },
            "none": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "low",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Good to read your discussion on mean, median, and mode. A quick way to remember them: the mean is the average, the median is the middle, and the mode is the most frequent value. Naming the concept that has been most difficult so far, along with the tools that might help, shows real ownership of your learning, and ALEKS explanations, course videos, and tutoring are all great resources. I also appreciated your thoughts on how these measures apply to your career, since knowing which one best represents a set of data helps you make sound decisions."
                    ],
                    "second": [
                        "none",
                        "You were missing the first response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 4 Discussion on Introduction to Statistics. Statistics are all around you, and understanding the statistics presented to you is essential for making informed decisions.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review."
            }
        },
        "5": {
            "full": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "full",
                        "Excellent posting on at least 3 different days. It is always good to spread out the material for retaining and repetition of your classmates’ posts."
                    ],
                    "first": [
                        "full",
                        "Great work comparing unit prices for your products. Breaking each price down to cents per unit and rounding to the nearest hundredth is exactly what makes a fair comparison possible across sizes and stores. Your conclusion about the better deal shows how this skill applies every time you shop, and it is worth remembering that the larger size is not always the cheaper option per unit. Keep using unit pricing to make informed decisions, especially as prices continue to change."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Comparing their products and stores with your own is a great way to double check unit price calculations and pick up new ideas for saving money."
                    ],
                    "third": [
                        "full",
                        "I appreciate this second response to a classmate. Looking at a variety of products and prices reinforces how unit rates help consumers spot the better deal."
                    ]
                },
                "general": "Thank you for completing Learning Unit 5 Discussion on Introduction to Algebra. Understanding the unit cost of different sizes of items is important, especially with today’s rising prices.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review.\nThe course has officially ended. Thank you for all your hard work in the course."
            },
            "one": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "partial",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Great work comparing unit prices for your products. Breaking each price down to cents per unit and rounding to the nearest hundredth is exactly what makes a fair comparison possible across sizes and stores. Your conclusion about the better deal shows how this skill applies every time you shop, and it is worth remembering that the larger size is not always the cheaper option per unit. Keep using unit pricing to make informed decisions, especially as prices continue to change."
                    ],
                    "second": [
                        "full",
                        "Thank you for responding to your classmate. Comparing their products and stores with your own is a great way to double check unit price calculations and pick up new ideas for saving money."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 5 Discussion on Introduction to Algebra. Understanding the unit cost of different sizes of items is important, especially with today’s rising prices.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review.\nThe course has officially ended. Thank you for all your hard work in the course."
            },
            "none": {
                "rows": {
                    "timeliness": [
                        "full",
                        "I appreciate you submitting your initial post on time."
                    ],
                    "frequency": [
                        "low",
                        "Please remember you need 3 total discussion responses on 3 different days. Your initial post counts as one response and then you need 2 responses to your classmates on different days."
                    ],
                    "first": [
                        "full",
                        "Great work comparing unit prices for your products. Breaking each price down to cents per unit and rounding to the nearest hundredth is exactly what makes a fair comparison possible across sizes and stores. Your conclusion about the better deal shows how this skill applies every time you shop, and it is worth remembering that the larger size is not always the cheaper option per unit. Keep using unit pricing to make informed decisions, especially as prices continue to change."
                    ],
                    "second": [
                        "none",
                        "You were missing the first response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ],
                    "third": [
                        "none",
                        "You were missing the second response to a classmate. Peer responses are a necessary part of the learning experience, and collaboration with peers enhances the overall learning process."
                    ]
                },
                "general": "Thank you for completing Learning Unit 5 Discussion on Introduction to Algebra. Understanding the unit cost of different sizes of items is important, especially with today’s rising prices.\nPlease see my comments within the grading rubric and reach out if you have any further questions. I also have put together a YouTube playlist (https://www.youtube.com/playlist?list=PLXGxpwXijBeUa4-frrcYQo4t5kJH2X4BM) where I am adding more and more of these problems in ALEKS for your review.\nThe course has officially ended. Thank you for all your hard work in the course."
            }
        }
    };

    // ---- Extra buttons built from the ones above ----
    // Each one copies an existing button for every Learning Unit and changes one rubric row.
    // To change a rating, use 'full', 'partial', 'low' or 'none' (same as above).
    //   oneLate:  One Response, but Timeliness gets the late rating and comment
    //   noneLate: No Response, but Timeliness gets the late rating and comment
    //   sameDay:  Full Credit, but Frequency gets the same-day rating and comment
    var LATE_TIMELINESS = [
        'none',
        "I appreciate your posting your discussion, but remember the initial post is due the Wednesday of the unit's week."
    ];
    var SAME_DAY_FREQUENCY = [
        'low',
        'Reminder: you want to post on 3 different days for full credit.'
    ];
    var EXTRA_BUTTONS = {
        oneLate:  { from: 'one',  row: 'timeliness', value: LATE_TIMELINESS },
        noneLate: { from: 'none', row: 'timeliness', value: LATE_TIMELINESS },
        sameDay:  { from: 'full', row: 'frequency',  value: SAME_DAY_FREQUENCY }
    };
    Object.keys(UNITS).forEach(function(n) {
        Object.keys(EXTRA_BUTTONS).forEach(function(kind) {
            var x = EXTRA_BUTTONS[kind];
            var base = UNITS[n][x.from];
            if (!base) return;
            var rows = {};
            Object.keys(base.rows).forEach(function(k) { rows[k] = base.rows[k].slice(); });
            rows[x.row] = x.value.slice();
            UNITS[n][kind] = { rows: rows, general: base.general };
        });
    });

    // Which courses show this toolbar, checked against the Canvas course name and code.
    // ANCORA Math is always MTH1101.
    var COURSE_FILTER = { include: /MTH\s*1101/i };
    function courseAllowed(courseName) {
        if (COURSE_FILTER.include && !COURSE_FILTER.include.test(courseName)) return false;
        if (COURSE_FILTER.exclude && COURSE_FILTER.exclude.test(courseName)) return false;
        return true;
    }

    var BUTTON_LABELS = {
        full: 'Full Credit',
        one: 'One Response',
        none: 'No Response',
        oneLate: 'One Response Late',
        noneLate: 'No Response Late',
        sameDay: 'Same Day Posts'
    };
    // =====================================================================

    // Unit number and topic from a title like
    // "Learning Unit 1 Discussion Question -- Ratios and Proportions"
    function unitInfo(assignmentName) {
        var name = assignmentName || '';
        var m = /Learning\s*Unit\s*(\d+)/i.exec(name);
        if (!m) return null;
        var t = /Discussion\s*Question\W*(.+)$/i.exec(name);
        return { number: parseInt(m[1], 10), topic: t ? t[1].trim() : '' };
    }

    // First name from Canvas's sortable name ("Last, First"), falling back to the display name
    function firstName(user) {
        if (!user) return '';
        var sortable = user.sortable_name || '';
        if (sortable.indexOf(',') !== -1) {
            var given = sortable.split(',')[1].trim().split(/\s+/)[0];
            if (given) return given;
        }
        return ((user.short_name || user.name || '').trim().split(/\s+/)[0]) || '';
    }

    function fillGreeting(text, user) {
        var first = firstName(user);
        return first ? text.replace(/\{First\}/g, first) : text.replace(/^\{First\},\n/, '');
    }


    function maxRating(c) { return c.ratings.reduce(function(a, b) { return b.points > a.points ? b : a; }); }
    function minRating(c) { return c.ratings.reduce(function(a, b) { return b.points < a.points ? b : a; }); }

    function findRow(rubric, pattern) {
        return rubric.filter(function(c) { return pattern.test(c.description || ''); })[0] || null;
    }

    // ---- Grading panel ----
    // kind: 'full', 'one', 'none', 'oneLate', 'noneLate', or 'sameDay'
    // Each button opens this panel with the ratings and comments filled in. The First Post
    // comment is left blank for a personal note. Nothing is sent to Canvas, and the student
    // sees nothing, until Submit is clicked.
    var busy = false;

    function ratingForPoints(criterion, pts) {
        // Ratings run from high to low; a rating covers points up to its own value
        var sorted = criterion.ratings.slice().sort(function(a, b) { return b.points - a.points; });
        var match = null;
        sorted.forEach(function(r) { if (r.points >= pts) match = r; });
        return match;
    }

    function pickRating(criterion, how) {
        if (how === 'full') return maxRating(criterion);
        if (how === 'partial') return criterion.ratings.filter(function(r) { return /partial/i.test(r.description || ''); })[0];
        if (how === 'low') return criterion.ratings.filter(function(r) { return /low/i.test(r.description || ''); })[0];
        return minRating(criterion);
    }

    function applyButton(kind) {
        if (busy || document.getElementById('ancora_panel')) return;
        var label = BUTTON_LABELS[kind];
        var courseId = window.location.pathname.split('/')[2];
        var assignId = new URLSearchParams(window.location.search).get('assignment_id');
        var studentId = getStudentId();
        if (!studentId) { showMsg('ERROR: Could not find student ID.'); return; }
        var subUrl = '/api/v1/courses/' + courseId + '/assignments/' + assignId + '/submissions/' + studentId;

        Promise.all([
            fetch('/api/v1/courses/' + courseId + '/assignments/' + assignId).then(function(r) { return r.json(); }),
            fetch(subUrl + '?include[]=submission_comments&include[]=user').then(function(r) { return r.json(); })
        ]).then(function(results) {
            var assignment = results[0], sub = results[1];
            var rubric = assignment.rubric;
            if (!rubric || !rubric.length) { showMsg('ERROR: No rubric found for this assignment.'); return; }
            var info = unitInfo(assignment.name);
            if (!info) { showMsg('ERROR: Could not find "Learning Unit" and a number in the title "' + assignment.name + '".'); return; }
            var unit = UNITS[info.number];
            if (!unit || !unit[kind]) { showMsg('ERROR: No ' + label + ' comments are set up yet for Learning Unit ' + info.number + '.'); return; }
            var spec = unit[kind];

            // Work out each row before showing anything
            var rows = [];
            var keys = Object.keys(ROWS);
            for (var i = 0; i < keys.length; i++) {
                var key = keys[i];
                var criterion = findRow(rubric, ROWS[key]);
                if (!criterion) {
                    showMsg('ERROR: Could not find the rubric row for "' + key + '". Rows found: ' +
                        rubric.map(function(c) { return c.description; }).join(', ') + '.');
                    return;
                }
                var chosen = pickRating(criterion, spec.rows[key][0]);
                if (!chosen) {
                    showMsg('ERROR: No "' + (spec.rows[key][0] === 'partial' ? 'Partial' : 'Low') + ' Marks" rating on the row "' + criterion.description + '".');
                    return;
                }
                rows.push({
                    key: key, criterion: criterion,
                    points: chosen.points, ratingId: chosen.id,
                    comment: key === 'first' ? '' : (spec.rows[key][1] || '')
                });
            }
            var general = fillGreeting('{First},\n' + spec.general + '\n' + SIGNATURE, sub.user);
            var who = firstName(sub.user);

            // ---- Build the panel ----
            var panel = document.createElement('div');
            panel.id = 'ancora_panel';
            panel.style.cssText = 'position:fixed;top:60px;right:16px;width:460px;max-height:82vh;overflow:auto;z-index:2147483647;' +
                'background:#fff;color:#222;border:2px solid #0770A3;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,0.3);' +
                'font:14px sans-serif;padding:14px;';
            panel.innerHTML = '<div style="font-weight:700;font-size:16px;margin-bottom:4px;">' + label +
                (who ? ' for ' + who : '') + ', Learning Unit ' + info.number + '</div>' +
                '<div style="color:#555;margin-bottom:10px;">Check the ratings, write the First Post comment, then click Submit. Nothing is saved until then.</div>';

            var totalEl = document.createElement('div');
            function updateTotal() {
                var t = rows.reduce(function(s, r) { return s + (isNaN(r.points) ? 0 : r.points); }, 0);
                var max = rows.reduce(function(s, r) { return s + maxRating(r.criterion).points; }, 0);
                totalEl.textContent = 'Total: ' + t + ' / ' + max;
            }

            var firstBox = null;
            rows.forEach(function(row) {
                var c = row.criterion;
                var box = document.createElement('div');
                box.style.cssText = 'border-top:1px solid #ddd;padding:8px 0;';
                var title = document.createElement('div');
                title.style.cssText = 'font-weight:600;margin-bottom:6px;';
                title.textContent = c.description;
                box.appendChild(title);

                var btnRow = document.createElement('div');
                btnRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:6px;';
                var input = document.createElement('input');
                input.type = 'number'; input.step = 'any'; input.min = '0';
                input.value = row.points;
                input.style.cssText = 'width:64px;padding:4px;border:1px solid #999;border-radius:4px;';
                var buttons = [];
                function highlight() {
                    buttons.forEach(function(b) {
                        var on = b.dataset.rid === String(row.ratingId);
                        b.style.background = on ? '#0770A3' : '#f3f3f3';
                        b.style.color = on ? '#fff' : '#222';
                    });
                    updateTotal();
                }
                c.ratings.slice().sort(function(a, b) { return b.points - a.points; }).forEach(function(r) {
                    var b = document.createElement('button');
                    b.type = 'button';
                    b.dataset.rid = r.id;
                    b.textContent = (r.description || 'Rating') + ' (' + r.points + ')';
                    b.style.cssText = 'padding:4px 8px;border:1px solid #bbb;border-radius:4px;cursor:pointer;font-size:12px;';
                    b.addEventListener('click', function() { row.points = r.points; row.ratingId = r.id; input.value = r.points; highlight(); });
                    buttons.push(b);
                    btnRow.appendChild(b);
                });
                input.addEventListener('input', function() {
                    var pts = parseFloat(input.value);
                    row.points = pts;
                    var r = isNaN(pts) ? null : ratingForPoints(c, pts);
                    row.ratingId = r ? r.id : null;
                    highlight();
                });
                btnRow.appendChild(input);
                box.appendChild(btnRow);

                var ta = document.createElement('textarea');
                ta.value = row.comment;
                ta.rows = row.key === 'first' ? 4 : 2;
                ta.placeholder = row.key === 'first' ? 'Write your First Post comment for this student' : 'Row comment';
                ta.style.cssText = 'width:100%;box-sizing:border-box;padding:6px;border:1px solid ' +
                    (row.key === 'first' ? '#0770A3' : '#bbb') + ';border-radius:4px;font:13px sans-serif;';
                ta.addEventListener('input', function() { row.comment = ta.value; });
                if (row.key === 'first') firstBox = ta;
                box.appendChild(ta);
                panel.appendChild(box);
                highlight();
            });

            totalEl.style.cssText = 'border-top:1px solid #ddd;padding:8px 0;font-weight:600;';
            panel.appendChild(totalEl);

            var gLabel = document.createElement('div');
            gLabel.style.cssText = 'font-weight:600;margin:4px 0 6px;';
            gLabel.textContent = 'General comment';
            panel.appendChild(gLabel);
            var gta = document.createElement('textarea');
            gta.value = general;
            gta.rows = 7;
            gta.style.cssText = 'width:100%;box-sizing:border-box;padding:6px;border:1px solid #bbb;border-radius:4px;font:13px sans-serif;';
            panel.appendChild(gta);

            var actions = document.createElement('div');
            actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px;';
            var cancel = document.createElement('button');
            cancel.textContent = 'Cancel';
            cancel.style.cssText = 'padding:6px 14px;border-radius:4px;border:1px solid #999;background:#fff;color:#222;cursor:pointer;';
            cancel.addEventListener('click', function() { panel.remove(); });
            var submit = document.createElement('button');
            submit.textContent = 'Submit';
            submit.style.cssText = 'padding:6px 14px;border-radius:4px;border:none;background:#0770A3;color:#fff;cursor:pointer;font-weight:600;';
            submit.addEventListener('click', function() {
                var bad = rows.filter(function(r) { return isNaN(r.points); });
                if (bad.length) { alert('Please enter points for: ' + bad.map(function(r) { return r.criterion.description; }).join(', ')); return; }
                if (!rows.filter(function(r) { return r.key === 'first'; })[0].comment.trim() &&
                    !confirm('The First Post comment is blank. Submit anyway?')) { firstBox.focus(); return; }
                panel.remove();
                saveAssessment(rows, gta.value, sub, subUrl, studentId, label);
            });
            actions.appendChild(cancel);
            actions.appendChild(submit);
            panel.appendChild(actions);
            document.body.appendChild(panel);
            firstBox.focus();
        }).catch(function(err) { showMsg('ERROR: ' + err.message); });
    }

    // ---- Save everything from the panel in one request ----
    function saveAssessment(rows, generalText, sub, subUrl, studentId, label) {
        busy = true;
        showMsg('Saving ' + label + ', please wait...');
        var params = new URLSearchParams();
        params.append('rubric_assessment[assessment_type]', 'grading');
        rows.forEach(function(r) {
            params.append('rubric_assessment[' + r.criterion.id + '][points]', r.points);
            if (r.ratingId) params.append('rubric_assessment[' + r.criterion.id + '][rating_id]', r.ratingId);
            params.append('rubric_assessment[' + r.criterion.id + '][comments]', r.comment || '');
        });
        // Skip the general comment if it is blank or this exact comment is already on the submission
        var norm = function(t) { return (t || '').replace(/\s+/g, ' ').trim(); };
        var already = (sub.submission_comments || []).some(function(c) { return norm(c.comment) === norm(generalText); });
        if (norm(generalText) && !already) params.append('comment[text_comment]', generalText);

        fetch(subUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': getCsrfToken() },
            body: params.toString()
        }).then(function(r) {
            if (!r.ok) { showMsg('ERROR: API call failed with status ' + r.status); busy = false; return; }
            closeMsg();
            reloadSameStudent(studentId, label + ' saved with comments. Click Next when ready.');
        }).catch(function(err) { showMsg('ERROR: ' + err.message); busy = false; });
    }

    // ---- Export rubric scores to CSV ----
    function exportRubricScores() {
        var courseId = window.location.pathname.split('/')[2];
        var assignId = new URLSearchParams(window.location.search).get('assignment_id');

        fetch('/api/v1/courses/' + courseId + '/assignments/' + assignId)
            .then(function(r){ return r.json(); })
            .then(function(assignment) {
                if (!assignment.rubric_settings) { alert('ERROR: No rubric settings found.'); return; }
                getAllPages('/api/v1/courses/' + courseId + '/enrollments?per_page=100', function(enrollments) {
                    getAllPages('/api/v1/courses/' + courseId + '/assignments/' + assignId + '/submissions?include[]=rubric_assessment&include[]=submission_comments&per_page=100', function(submissions) {
                        var critOrder = {}, critRatingDescs = {};
                        var header = ['Student Name','Student ID','Posted Score','Attempt Number','Comments'];
                        assignment.rubric.forEach(function(criterion, i) {
                            critOrder[criterion.id] = i;
                            critRatingDescs[criterion.id] = {};
                            criterion.ratings.forEach(function(r){ critRatingDescs[criterion.id][r.id] = r.description; });
                            header.push(csvEncode('Rating: ' + criterion.description));
                            header.push(csvEncode('Points: ' + criterion.description));
                        });
                        var rows = [header];
                        submissions.forEach(function(sub) {
                            var enr = enrollments.find(function(e){ return e.user_id === sub.user_id; });
                            if (!enr) return;
                            var u = enr.user;
                            var comments = (sub.submission_comments||[]).map(function(c){ return c.comment; }).join(' | ');
                            var row = [u.name, u.sis_user_id, sub.score, sub.attempt, csvEncode(comments)];
                            var crits = [];
                            if (sub.rubric_assessment) {
                                Object.keys(sub.rubric_assessment).forEach(function(k) {
                                    var v = sub.rubric_assessment[k];
                                    crits.push({ id: k, points: v.points, rating: (critRatingDescs[k]||{})[v.rating_id] });
                                });
                            }
                            crits.sort(function(a,b){ return critOrder[a.id]-critOrder[b.id]; });
                            crits.forEach(function(c){ row.push(csvEncode(c.rating)); row.push(c.points); });
                            rows.push(row);
                        });
                        var csv = rows.map(function(r){ return r.join(','); }).join('\n');
                        var a = document.createElement('a');
                        a.href = URL.createObjectURL(new Blob([csv], {type:'text/csv'}));
                        var title = document.title.replace('SpeedGrader','').trim().replace(/[^a-zA-Z0-9]+/g,'_');
                        var context = document.getElementById('context_title')?.innerText || '';
                        a.download = title + '_' + context.replace(/[^a-zA-Z0-9]+/g,'_') + '.csv';
                        a.click();
                    });
                });
            });
    }

    // ---- Toolbar injection (only on Learning Unit discussions) ----
    function buildToolbar() {
        if (document.getElementById('ancora_toolbar')) return true;

        var statsEl = document.querySelector('[data-testid="graded-students-count"]');
        var flexFlex = statsEl ? statsEl.closest('[class*="flex-flex"]') : null;
        var flexItem = flexFlex ? flexFlex.closest('[class*="flexItem"]') : null;

        var toolbar = document.createElement('div');
        toolbar.id = 'ancora_toolbar';
        toolbar.style.cssText = flexItem
            ? 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-right:8px;'
            : 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;flex-wrap:wrap;gap:8px;background:#fff;padding:4px;border-radius:6px;box-shadow:0 2px 6px rgba(0,0,0,0.25);';

        function makeButton(id, text, color, onClick) {
            var btn = document.createElement('button');
            btn.id = id;
            btn.textContent = text;
            btn.style.cssText = 'padding:6px 14px;border-radius:4px;border:none;cursor:pointer;font-size:13px;font-weight:500;background:' + color + ';color:#fff;white-space:nowrap;';
            btn.addEventListener('click', onClick);
            return btn;
        }

        toolbar.appendChild(makeButton('ancora_full_btn', BUTTON_LABELS.full, '#0770A3', function() { applyButton('full'); }));
        toolbar.appendChild(makeButton('ancora_one_btn',  BUTTON_LABELS.one,  '#B8640B', function() { applyButton('one'); }));
        toolbar.appendChild(makeButton('ancora_none_btn', BUTTON_LABELS.none, '#B4272B', function() { applyButton('none'); }));
        toolbar.appendChild(makeButton('ancora_onelate_btn',  BUTTON_LABELS.oneLate,  '#8A4A08', function() { applyButton('oneLate'); }));
        toolbar.appendChild(makeButton('ancora_nonelate_btn', BUTTON_LABELS.noneLate, '#7E1B1E', function() { applyButton('noneLate'); }));
        toolbar.appendChild(makeButton('ancora_sameday_btn',  BUTTON_LABELS.sameDay,  '#2E7D6B', function() { applyButton('sameDay'); }));
        toolbar.appendChild(makeButton('ancora_export_btn', 'Export Rubric Scores', '#6a2c91', exportRubricScores));

        if (flexItem && flexItem.parentNode) {
            flexItem.parentNode.insertBefore(toolbar, flexItem);
        } else {
            document.body.appendChild(toolbar);
        }
        console.log('[ANCORA] Toolbar injected.');
        return true;
    }

    // Show the toolbar only when the assignment is a Learning Unit discussion
    var courseIdLoad = window.location.pathname.split('/')[2];
    var assignIdLoad = new URLSearchParams(window.location.search).get('assignment_id');
    Promise.all([
        fetch('/api/v1/courses/' + courseIdLoad).then(function(r) { return r.json(); }),
        fetch('/api/v1/courses/' + courseIdLoad + '/assignments/' + assignIdLoad).then(function(r) { return r.json(); })
    ])
        .then(function(results) {
            var course = results[0], a = results[1];
            if (!courseAllowed((course.name || '') + ' ' + (course.course_code || ''))) {
                console.log('[ANCORA] Course does not match COURSE_FILTER, toolbar hidden.'); return;
            }
            if (!unitInfo(a.name)) { console.log('[ANCORA] Not a Learning Unit discussion, toolbar hidden.'); return; }
            var attempts = 0;
            var timer = setInterval(function() {
                attempts++;
                if (buildToolbar() || attempts > 50) clearInterval(timer);
            }, 300);
        })
        .catch(function(err) { console.log('[ANCORA] Could not check assignment:', err); });
})();
