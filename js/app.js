/*!
 * 마크 오류 분석기 — 화면 조작 (입력 · 결과 렌더 · 복사 · 마스킹 · 테마)
 */
(function (root) {
  'use strict';

  var ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V3.6a1.1 1.1 0 0 0-1.1-1.1H3.6a1.1 1.1 0 0 0-1.1 1.1v5.8a1.1 1.1 0 0 0 1.1 1.1h1.9"/></svg>';
  var ICON_EXT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5h6v6M12.5 3.5L7 9M11 9.5v3H3.5v-7.5h3"/></svg>';
  var ICON_CHEV = '<svg class="chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5"/></svg>';
  var ICON_SUN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="3.1"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1"/></svg>';
  var ICON_MOON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.2 9.6A5.4 5.4 0 0 1 6.4 2.8a5.4 5.4 0 1 0 6.8 6.8z"/></svg>';

  var state = {
    result: null,
    rawText: '',
    masked: true,
    theme: 'dark',
    loading: false,
    sourceUrl: null,
    lastEvidenceText: '',
    lastSummaryText: ''
  };

  // mclo.gs 공개 링크를 그대로 붙여넣으면 원문 API(CORS 허용 확인됨)에서 로그만 받아 분석한다.
  var MCLO_URL_RE = /^\s*(?:https?:\/\/)?(?:www\.)?mclo\.gs\/([A-Za-z0-9]{4,24})\/?\s*$/i;
  var MCLO_RAW = 'https://api.mclo.gs/1/raw/';

  var els = {};
  var emptyHtml = '';
  var toastTimer = null;

  /* ------------------------------------------------------------------ *
   *  유틸
   * ------------------------------------------------------------------ */
  function $(sel, r) { return (r || document).querySelector(sel); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function fmt(text) {
    var s = esc(text);
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/`([^`]+)`/g, '<code class="inline">$1</code>');
    return s;
  }

  function M(text) {
    var s = String(text == null ? '' : text);
    return state.masked ? root.MCMask.maskText(s).text : s;
  }

  function toast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, 2400);
  }

  function confClass(f) { return f.confidence >= 85 ? 'conf-high' : f.confidence >= 65 ? 'conf-mid' : 'conf-low'; }
  function diffClass(d) { return d === '쉬움' ? 'diff-easy' : d === '보통' ? 'diff-medium' : 'diff-hard'; }

  function shortenOs(os) {
    if (!os) return null;
    var s = String(os)
      .replace(/:amd64:\S+/, ' (amd64)')
      .replace(/:x86:\S+/, ' (x86)')
      .replace(/\s+version\s+[\d.]+$/i, '')
      .trim();
    if (s.length > 36) s = s.slice(0, 34) + '…';
    return s;
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* noop */ }
    document.body.removeChild(ta);
  }

  function copyText(text, okMsg) {
    window.__lastCopied = text;
    var done = function () { toast(okMsg || '복사했습니다'); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      } else {
        fallbackCopy(text); done();
      }
    } catch (e) {
      fallbackCopy(text); done();
    }
  }

  /* ------------------------------------------------------------------ *
   *  결과 렌더링
   * ------------------------------------------------------------------ */
  function renderSteps(steps, maskFn) {
    return '<ol class="steps">' + steps.map(function (st, i) {
      var extra = '';
      if (st.code) {
        extra += '<span class="step-code"><span>' + esc(maskFn(st.code)) + '</span>' +
          '<button type="button" class="copy-mini" data-copy="' + esc(st.code) + '" aria-label="복사" title="복사">' + ICON_COPY + '</button></span>';
      }
      if (st.link) {
        extra += '<a class="step-link" href="' + esc(st.link.url) + '" target="_blank" rel="noopener noreferrer">' + esc(st.link.label) + ICON_EXT + '</a>';
      }
      return '<li class="step"><span class="step-num">' + (i + 1) + '</span><div class="step-body">' +
        '<strong>' + fmt(maskFn(st.title)) + '</strong>' +
        '<p>' + fmt(maskFn(st.body)) + '</p>' +
        (extra ? '<div class="step-extra">' + extra + '</div>' : '') +
        '</div></li>';
    }).join('') + '</ol>';
  }

  function renderTable(table) {
    if (!table) return '';
    var hl = table.highlight || [];
    return '<section class="block"><div class="table-wrap"><table class="data-table">' +
      '<caption>' + esc(table.caption) + '</caption>' +
      '<thead><tr>' + table.columns.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead>' +
      '<tbody>' + table.rows.map(function (r, i) {
        return '<tr class="' + (hl.indexOf(i) !== -1 ? 'hl' : '') + '">' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table></div></section>';
  }

  function renderCulprits(f) {
    var chips = [];
    (f.suspects || []).forEach(function (s) {
      var cls = (s.role === '요구한 모드') ? 'plain' : 'suspect';
      chips.push('<span class="culprit ' + cls + '"><span class="role">' + esc(s.role || '의심 모드') + '</span>' +
        '<strong>' + esc(M(s.name || s.id)) + '</strong>' +
        (s.name ? '<span class="cid">' + esc(s.id) + '</span>' : '') +
        (s.version ? '<span class="cver">' + esc(s.version) + '</span>' : '') + '</span>');
    });
    (f.missing || []).forEach(function (d) {
      chips.push('<span class="culprit missing"><span class="role">빠진 모드</span><strong>' + esc(d.id) + '</strong>' +
        (d.name ? '<span class="cid">' + esc(d.name) + '</span>' : '') +
        (d.range ? '<span class="cid">' + esc(d.range) + '</span>' : '') + '</span>');
    });
    return chips.length ? '<div class="culprits">' + chips.join('') + '</div>' : '';
  }

  function evidenceHtml(lines) {
    return lines.map(function (e) {
      var raw = String(e.text);
      var shown = state.masked ? root.MCMask.maskText(raw).text : raw;
      var html = esc(shown).replace(/\[(사용자|경로|인스턴스|IP|UUID|토큰|서버주소)\]/g, '<span class="tok">[$1]</span>');
      return '<div class="term-line is-hit"><span class="ln">' + e.line + '</span><span class="lt">' + html + '</span></div>';
    }).join('');
  }

  function maskStatsLabel(counts, total) {
    if (!total) return '마스킹할 항목 없음';
    var parts = [];
    if (counts.user) parts.push('사용자 ' + counts.user);
    if (counts.path) parts.push('경로 ' + counts.path);
    if (counts.instance) parts.push('인스턴스 ' + counts.instance);
    if (counts.ip) parts.push('IP ' + counts.ip);
    if (counts.uuid) parts.push('UUID ' + counts.uuid);
    if (counts.token) parts.push('토큰 ' + counts.token);
    if (counts.host) parts.push('서버 ' + counts.host);
    return '마스킹 ' + total + '건 (' + parts.join(' · ') + ')';
  }

  function infoGrid(result) {
    var info = result.info;
    var loader = (info.loaderLabel || '바닐라') + (info.loaderVersion ? ' ' + info.loaderVersion : '');
    var java = info.javaVersion ? (info.javaVersion + (info.javaMajor ? ' · Java ' + info.javaMajor : '')) : (info.javaMajor ? 'Java ' + info.javaMajor : '알 수 없음');
    var launcher = info.launcherLabel || '알 수 없음';
    var kindShort = ({ 'crash-report': '크래시 리포트', 'log': 'latest.log', 'launcher-log': '런처 로그', 'other': '텍스트' })[result.kind] || result.kind;
    var items = [
      ['Minecraft', info.minecraft || '알 수 없음', true],
      ['로더', loader, true],
      ['런처', launcher, true],
      ['Java', java, true],
      ['운영체제', shortenOs(info.os) || '알 수 없음', false],
      ['모드', info.modCount ? info.modCount + '개' : '없음 / 감지 안 됨', true],
      ['종료 코드', (info.exitCode !== null && info.exitCode !== undefined) ? String(info.exitCode) : '없음', true],
      ['로그 종류', kindShort, true]
    ];
    return '<section class="block"><h3 class="block-title">탐지 정보</h3><dl class="info-grid">' +
      items.map(function (it) {
        return '<div class="info-item"><dt>' + esc(it[0]) + '</dt><dd' + (it[2] ? ' class="mono"' : '') + ' title="' + esc(it[1]) + '">' + esc(it[1]) + '</dd></div>';
      }).join('') + '</dl></section>';
  }

  function renderResult(result) {
    var pane = els.resultPane;
    var f = result.findings[0];
    var out = [];
    var others = result.findings.slice(1);
    var evLines = f.evidence || [];

    out.push('<div class="result">');

    // status line
    out.push('<div class="result-top">' +
      '<span class="status"><span class="status-dot ' + confClass(f) + '"></span>' + esc(result.kindLabel) + ' · 확실도 ' + esc(f.confidenceLabel) + ' (' + f.confidence + '%)</span>' +
      '<span class="result-sep" aria-hidden="true">·</span>' +
      '<span class="diff ' + diffClass(f) + '">난이도 ' + esc(f.difficulty) + '</span>' +
      '</div>');

    out.push('<h2 class="verdict-title" id="verdict-title">' + esc(M(f.title)) + '</h2>');
    out.push('<p class="verdict-desc">' + fmt(M(f.description)) + '</p>');
    out.push(renderCulprits(f));

    // actions
    out.push('<div class="result-actions">' +
      '<button type="button" class="btn btn-primary btn-sm" data-copy-summary>' + ICON_COPY + '요약 복사</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-copy-evidence>' + ICON_COPY + '근거 로그 복사</button>' +
      '</div>');

    // steps
    out.push('<section class="block"><h3 class="block-title">해결 순서 <span class="muted">· ' + f.steps.length + '단계</span></h3>' + renderSteps(f.steps, M) + '</section>');

    // info grid
    out.push(infoGrid(result));

    // evidence
    var sourceText = state.rawText || evLines.map(function (e) { return e.text; }).join('\n');
    var mres = root.MCMask.maskText(sourceText);
    var statsLabel = state.masked ? maskStatsLabel(mres.counts, mres.total) : '마스킹 꺼짐 — 원문 그대로 표시';
    out.push('<section class="block"><div class="evidence-head"><h3 class="block-title">근거 로그</h3>' +
      '<span class="mask-stats' + (state.masked ? '' : ' off') + '">' + esc(statsLabel) + '</span></div>' +
      (evLines.length ? '<div class="terminal" tabindex="0" aria-label="근거 로그">' + evidenceHtml(evLines) + '</div>' : '') +
      '</section>');

    // table
    if (f.table) out.push(renderTable(f.table));

    // notes
    if (f.notes && f.notes.length) {
      out.push('<ul class="notes">' + f.notes.map(function (n) { return '<li>' + fmt(M(n)) + '</li>'; }).join('') + '</ul>');
    }

    // other findings
    if (others.length) {
      out.push('<section class="block"><h3 class="block-title">함께 확인할 것 <span class="muted">· ' + others.length + '개</span></h3><div class="other-findings">');
      others.forEach(function (g) {
        out.push('<details class="mini-finding"><summary><span>' + esc(M(g.title)) + '</span>' +
          '<span class="badge ' + confClass(g) + '">확실도 ' + g.confidence + '%</span>' + ICON_CHEV + '</summary>' +
          '<div class="mini-body"><p>' + fmt(M(g.description)) + '</p>');
        if (g.steps && g.steps.length) out.push(renderSteps(g.steps, M));
        out.push('</div></details>');
      });
      out.push('</div></section>');
    }

    out.push('</div>');

    pane.innerHTML = out.join('');

    // 복사용 텍스트 미리 계산
    state.lastEvidenceText = evLines.map(function (e) {
      return state.masked ? root.MCMask.maskText(String(e.text)).text : String(e.text);
    }).join('\n');
    state.lastSummaryText = root.MCAnalyzer.buildSummary(result, { masked: state.masked, rawText: state.rawText });
  }

  /* ------------------------------------------------------------------ *
   *  동작
   * ------------------------------------------------------------------ */
  function mcloIdOf(text) {
    var m = String(text == null ? '' : text).match(MCLO_URL_RE);
    return m ? m[1] : null;
  }

  function setLoading(flag, message) {
    state.loading = !!flag;
    if (els.analyzeBtn) els.analyzeBtn.disabled = !!flag;
    if (flag) {
      els.resultPane.innerHTML = '<div class="empty-state" id="loading-state" role="status"><p class="empty-lead">' + esc(message || '불러오는 중입니다…') + '</p></div>';
    }
  }

  function restoreAfterMcloError(msg) {
    toast(msg);
    if (state.result) renderResult(state.result);
    else els.resultPane.innerHTML = emptyHtml;
  }

  function fetchMclo(id, url) {
    setLoading(true, 'mclo.gs에서 로그를 불러오는 중입니다…');
    window.__mcloLastUrl = MCLO_RAW + id;
    return fetch(MCLO_RAW + encodeURIComponent(id), { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) {
          var err = new Error('mclo.gs HTTP ' + res.status);
          err.mcloStatus = res.status;
          throw err;
        }
        return res.text();
      })
      .then(function (logText) {
        setLoading(false);
        var body = String(logText == null ? '' : logText);
        if (!body.trim() || /^\s*\{\s*"success"\s*:\s*false/.test(body)) {
          restoreAfterMcloError('mclo.gs에서 로그를 찾지 못했습니다. 링크와 공개 설정을 확인해 주십시오.');
          return null;
        }
        els.textarea.value = body;
        toast('mclo.gs에서 로그를 불러와 분석했습니다.');
        return analyzeText(body, url);
      })
      .catch(function (err) {
        if (state.loading) setLoading(false);
        var msg = (err && err.mcloStatus === 404)
          ? 'mclo.gs에서 로그를 찾지 못했습니다. 링크와 공개 설정을 확인해 주십시오.'
          : 'mclo.gs에서 로그를 불러오지 못했습니다. 네트워크와 링크를 확인해 주십시오.';
        restoreAfterMcloError(msg);
        return null;
      });
  }

  function analyzeText(text, sourceUrl) {
    var result;
    try {
      result = root.MCAnalyzer.analyze(text);
    } catch (err) {
      if (root.console && console.error) console.error(err);
      toast('분석 중 오류가 발생했습니다. 다른 로그로 다시 시도해 주십시오.');
      return null;
    }
    state.result = result;
    state.rawText = text;
    state.sourceUrl = sourceUrl || null;
    renderResult(result);
    if (window.matchMedia && window.matchMedia('(max-width: 1000px)').matches) {
      setTimeout(function () {
        try {
          var hb = 64;
          var header = document.querySelector('.site-header');
          if (header) hb = Math.round(header.getBoundingClientRect().bottom) + 6;
          var y = els.resultPane.getBoundingClientRect().top + window.scrollY - hb;
          window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' });
        } catch (e) { /* noop */ }
      }, 40);
    }
    return result;
  }

  function runAnalyze() {
    if (state.loading) return null;
    var text = els.textarea.value;
    if (!text || !text.trim()) {
      toast('분석할 로그를 붙여넣어 주십시오.');
      try { els.textarea.focus(); } catch (e) { /* noop */ }
      return null;
    }
    var mcloId = mcloIdOf(text);
    if (mcloId) return fetchMclo(mcloId, text.trim());
    return analyzeText(text, null);
  }

  function clearAll() {
    els.textarea.value = '';
    state.result = null;
    state.rawText = '';
    state.sourceUrl = null;
    state.lastEvidenceText = '';
    state.lastSummaryText = '';
    els.resultPane.innerHTML = emptyHtml;
    toast('입력과 결과를 지웠습니다.');
  }

  function setMasked(v, silent) {
    state.masked = !!v;
    if (els.maskToggle) els.maskToggle.checked = state.masked;
    try { localStorage.setItem('mc-crash-mask', state.masked ? '1' : '0'); } catch (e) { /* noop */ }
    if (state.result) renderResult(state.result);
    if (!silent) toast(state.masked ? '마스킹을 켰습니다 — 표시·복사 내용이 가려집니다.' : '마스킹을 껐습니다 — 원문이 그대로 보입니다.');
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    if (els.themeToggle) {
      var svg = els.themeToggle.querySelector('svg');
      if (svg) svg.outerHTML = state.theme === 'dark' ? ICON_MOON : ICON_SUN;
      els.themeToggle.setAttribute('aria-label', state.theme === 'dark' ? '라이트 테마로 바꾸기' : '다크 테마로 바꾸기');
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#171615' : '#FCF5F1');
  }

  function toggleTheme() {
    var next = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem('mc-crash-theme', next); } catch (e) { /* noop */ }
  }

  function readFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('5MB 이하 파일만 읽을 수 있습니다.'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      els.textarea.value = String(reader.result == null ? '' : reader.result);
      toast(file.name + ' 파일을 읽었습니다.');
      runAnalyze();
    };
    reader.onerror = function () { toast('파일을 읽지 못했습니다.'); };
    reader.readAsText(file);
  }

  /* ------------------------------------------------------------------ *
   *  초기화
   * ------------------------------------------------------------------ */
  function init() {
    els.textarea = $('#log-input');
    els.dropzone = $('#dropzone');
    els.resultPane = $('#result-pane');
    els.maskToggle = $('#mask-toggle');
    els.analyzeBtn = $('#analyze-btn');
    els.clearBtn = $('#clear-btn');
    els.fileInput = $('#file-input');
    els.themeToggle = $('#theme-toggle');
    els.toast = $('#toast');
    if (!els.textarea || !els.resultPane) return;

    emptyHtml = els.resultPane.innerHTML;

    // 저장된 설정
    try {
      var savedMask = localStorage.getItem('mc-crash-mask');
      state.masked = savedMask === null ? true : savedMask !== '0';
    } catch (e) { state.masked = true; }
    if (els.maskToggle) els.maskToggle.checked = state.masked;

    var savedTheme = document.documentElement.getAttribute('data-theme');
    applyTheme(savedTheme === 'light' ? 'light' : 'dark');

    // 입력
    els.textarea.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); runAnalyze(); }
    });

    if (els.analyzeBtn) els.analyzeBtn.addEventListener('click', function () { runAnalyze(); });
    if (els.clearBtn) els.clearBtn.addEventListener('click', clearAll);
    if (els.fileInput) els.fileInput.addEventListener('change', function () {
      if (els.fileInput.files && els.fileInput.files.length) {
        readFile(els.fileInput.files[0]);
        els.fileInput.value = '';
      }
    });

    // 마스킹 토글
    if (els.maskToggle) els.maskToggle.addEventListener('change', function () { setMasked(els.maskToggle.checked); });

    // 테마
    if (els.themeToggle) els.themeToggle.addEventListener('click', toggleTheme);

    // 드래그 앤 드롭
    if (els.dropzone) {
      ['dragenter', 'dragover'].forEach(function (evt) {
        els.dropzone.addEventListener(evt, function (e) {
          if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') === -1) return;
          e.preventDefault();
          e.stopPropagation();
          els.dropzone.classList.add('is-drag');
        });
      });
      els.dropzone.addEventListener('dragleave', function (e) {
        if (e.relatedTarget && els.dropzone.contains(e.relatedTarget)) return;
        els.dropzone.classList.remove('is-drag');
      });
      els.dropzone.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        els.dropzone.classList.remove('is-drag');
        var dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length) readFile(dt.files[0]);
      });
    }
    window.addEventListener('dragover', function (e) {
      if (e.dataTransfer && e.dataTransfer.types && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') !== -1) e.preventDefault();
    });
    window.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) e.preventDefault();
    });

    // 결과 영역 버튼 (이벤트 위임)
    els.resultPane.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-copy-summary],[data-copy-evidence],[data-copy]') : null;
      if (!t) return;
      if (t.hasAttribute('data-copy-summary')) {
        if (!state.result) return;
        var text = root.MCAnalyzer.buildSummary(state.result, { masked: state.masked, rawText: state.rawText });
        state.lastSummaryText = text;
        copyText(text, state.masked ? '요약을 복사했습니다 (마스킹 적용)' : '요약을 복사했습니다 (마스킹 꺼짐)');
      } else if (t.hasAttribute('data-copy-evidence')) {
        copyText(state.lastEvidenceText || '', state.masked ? '근거 로그를 복사했습니다 (마스킹 적용)' : '근거 로그를 복사했습니다');
      } else {
        copyText(t.getAttribute('data-copy') || '', '복사했습니다');
      }
    });
  }

  var api = {
    state: state,
    init: init,
    runAnalyze: runAnalyze,
    clearAll: clearAll,
    setMasked: setMasked,
    applyTheme: applyTheme
  };
  root.MCApp = api;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof window !== 'undefined' ? window : this);
