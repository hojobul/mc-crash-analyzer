/*!
 * 마크 오류 분석기 — 진입점 (파싱 → 규칙 평가 → 요약문 생성)
 */
(function (root) {
  'use strict';

  var VERSION = '3.1.0';

  function analyze(text) {
    var safe = String(text == null ? '' : text);
    var model = root.MCParser.parse(safe);
    var findings = root.MCRules.evaluate(model);
    var kindLabels = {
      'crash-report': '크래시 리포트',
      'log': '게임 로그 (latest.log)',
      'launcher-log': '런처 로그',
      'other': '텍스트'
    };
    return {
      ok: true,
      version: VERSION,
      kind: model.kind,
      kindLabel: kindLabels[model.kind] || model.kind,
      info: model.info,
      mods: model.mods,
      findings: findings,
      stats: {
        lines: model.lines.length,
        chars: model.text.length,
        modCount: model.mods.length,
        ruleCount: root.MCRules.RULE_COUNT
      }
    };
  }

  function maskIf(text, masked) {
    if (text == null) return '';
    if (!masked) return String(text);
    return root.MCMask.maskText(String(text)).text;
  }

  /**
   * 디스코드·카페·한마포에 붙여넣기 좋은 한국어 진단 요약문.
   * masked=true면 요약문 전체에 마스킹을 적용한다.
   */
  function buildSummary(result, opts) {
    opts = opts || {};
    var masked = opts.masked !== false;
    if (!result || !result.findings || !result.findings.length) return '';
    var primary = result.findings[0];
    var info = result.info || {};
    var m = function (s) { return maskIf(s, masked); };
    var lines = [];

    lines.push('■ 마크 오류 분석기 진단 요약');
    lines.push('원인: ' + m(primary.title));
    lines.push('확실도: ' + primary.confidenceLabel + ' (' + primary.confidence + '%) · 해결 난이도: ' + primary.difficulty);
    lines.push('');

    var env = [];
    env.push('Minecraft ' + (info.minecraft || '알 수 없음'));
    env.push((info.loaderLabel || '바닐라') + (info.loaderVersion ? ' ' + info.loaderVersion : ''));
    env.push('Java ' + (info.javaVersion || info.javaMajor || '알 수 없음'));
    if (info.modCount) env.push('모드 ' + info.modCount + '개');
    if (info.launcherLabel) env.push('런처 ' + info.launcherLabel);
    if (info.exitCode !== null && info.exitCode !== undefined) env.push('종료 코드 ' + info.exitCode);
    lines.push('[환경] ' + env.join(' · '));

    if (primary.suspects && primary.suspects.length) {
      lines.push('[원인 모드] ' + primary.suspects.map(function (s) {
        return (s.name ? s.name + ' ' : '') + '(' + s.id + (s.version ? ' ' + s.version : '') + ')';
      }).join(', '));
    }
    if (primary.missing && primary.missing.length) {
      lines.push('[빠진 모드] ' + primary.missing.map(function (d) {
        return d.id + (d.range ? ' ' + d.range : '') + (d.requiredBy ? ' ← ' + d.requiredBy : '');
      }).join(', '));
    }
    if (info.exception) lines.push('[예외] ' + info.exception.split('\n')[0].slice(0, 180));
    lines.push('');

    if (primary.steps && primary.steps.length) {
      lines.push('해결 순서');
      primary.steps.forEach(function (st, i) {
        lines.push((i + 1) + '. ' + st.title + (st.code ? '  ' + st.code : ''));
      });
      lines.push('');
    }

    var others = result.findings.slice(1, 3);
    if (others.length) {
      lines.push('함께 확인: ' + others.map(function (f) { return m(f.title); }).join(' / '));
      lines.push('');
    }

    lines.push(masked
      ? '※ 사용자 이름·경로·IP·UUID·토큰·서버 주소는 자동으로 마스킹했습니다. 로그 원문은 이 브라우저 밖으로 나가지 않았습니다.'
      : '※ 마스킹이 꺼져 있습니다. 공유하기 전에 마스킹을 켜는 것을 권장합니다.');

    var out = lines.join('\n');
    return masked ? root.MCMask.maskText(out).text : out;
  }

  var api = {
    VERSION: VERSION,
    analyze: analyze,
    buildSummary: buildSummary,
    mask: function (t) { return root.MCMask.maskText(t); }
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  root.MCAnalyzer = api;
})(typeof window !== 'undefined' ? window : this);
