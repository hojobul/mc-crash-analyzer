/*!
 * 마크 오류 분석기 — 개인정보 마스킹 모듈 (v1)
 * 로그에 들어 있는 사용자 이름 경로 · 한글 경로 · IP · UUID · 세션 토큰 · 서버 주소를
 * 공유해도 안전한 자리표시자로 바꾼다. 100% 브라우저 로컬 동작.
 */
(function (root) {
  'use strict';

  var HANGUL = /[\uAC00-\uD7A3]/;
  var PLACEHOLDER = /^\[(?:사용자|경로|인스턴스)\]$/;

  function makeCounts() {
    return { user: 0, path: 0, instance: 0, ip: 0, uuid: 0, token: 0, host: 0 };
  }

  // IPv4 처럼 보이는 4자리 버전 문자열(NeoForge 26.3.0.76 · JEI 15.2.0.27 등)을 구분하는 판별식.
  // 1) 앞에 버전 문맥이 있는지: version · 버전 · java · jdk · forge · neoforge · fabric · loader · minecraft · mc · v
  function isVersionContext(before) {
    return /(?:^|[^a-z0-9])(?:version|버전|java|jdk|jre|forge|neoforge|fabric|fabricloader|quilt|loader|minecraft|mc|build|hotfix)\s*(?:v(?:er(?:sion)?)?\.?)?\s*[:=@#_\-+\\/\s]*$|(?:^|[^a-z0-9])v\s*$/i.test(before);
  }

  // 2) 뒤에 릴리스 접미사(-release · -hotspot · +mc1.21)나 파일 확장자(.jar)가 붙어 있는지
  function isVersionSuffix(after) {
    return /^(?:[-+][A-Za-z0-9]|\.(?:jar|zip|json|toml|txt|log|class|java|png|mca|nbt|dat|mcmeta|mrpack|litematic)\b)/i.test(after);
  }

  // 3) 사설·루프백·링크로컬·CGNAT·멀티캐스트 등 실제 IPv4 의미가 분명한 대역 → 문맥과 무관하게 항상 가린다.
  function isSpecialIp(parts) {
    var a = parseInt(parts[0], 10), b = parseInt(parts[1], 10);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }

  // 4) 문맥이 없어도 버전 모양인지: major.minor.0.build (예: 26.3.0.76 · 15.2.0.27)
  //    셋째 자리가 0 이고 마지막 빌드 번호가 앞의 주·부 버전보다 큰 4자리만 버전으로 본다.
  //    판별이 안 되면 개인정보 보호를 위해 [IP]로 가린다.
  function looksLikeVersion(parts) {
    var a = parseInt(parts[0], 10), b = parseInt(parts[1], 10), c = parseInt(parts[2], 10), d = parseInt(parts[3], 10);
    return c === 0 && a >= 1 && a <= 30 && b <= 15 && d >= 10 && d > a && d > b;
  }

  /**
   * 텍스트를 마스킹한다.
   * @param {string} input
   * @returns {{text: string, counts: Object, total: number}}
   */
  function maskText(input) {
    var t = String(input == null ? '' : input);
    var counts = makeCounts();
    var bump = function (k, n) { counts[k] += (n || 1); };

    // --- 1. 실행 인자 · 계정 이름 -----------------------------------------
    // --username 홍길동
    t = t.replace(/(--(?:username|userName)\s+)(?:"[^"]*"|'[^']*'|\S+)/g, function (m, p1) {
      bump('user');
      return p1 + '[사용자]';
    });

    // --uuid <UUID> 는 UUID 로 따로 표시
    t = t.replace(/(--uuid\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, function (m, p1) {
      bump('uuid');
      return p1 + '[UUID]';
    });

    // --accessToken ... / --session ... / --clientId ... / --xuid ...
    t = t.replace(/(--(?:accessToken|session|sessionToken|authToken|clientId|xuid|refreshToken)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, function (m, p1) {
      bump('token');
      return p1 + '[토큰]';
    });

    // Setting user: 홍길동
    t = t.replace(/(Setting user:\s*)(\S+)/g, function (m, p1) {
      bump('user');
      return p1 + '[사용자]';
    });

    // key=value 형태의 토큰
    t = t.replace(/\b(accessToken|sessionToken|authToken|refreshToken|sessionId|token)(\s*[:=]\s*)(["']?)([A-Za-z0-9._\-]{12,})\3/g, function (m, k, sep, q) {
      bump('token');
      return k + sep + q + '[토큰]' + q;
    });

    // Authorization: Bearer ...
    t = t.replace(/\b(Bearer\s+)([A-Za-z0-9._\-]{12,})/g, function (m, p1) {
      bump('token');
      return p1 + '[토큰]';
    });

    // --- 1b. 런처 인스턴스(프로필) 이름 -------------------------------------
    // C:\Users\홍길동\AppData\Roaming\ModrinthApp\profiles\내 모드팩\logs
    //   → C:\Users\[사용자]\AppData\Roaming\ModrinthApp\profiles\[인스턴스]\logs
    // 런처 종류(ModrinthApp·PrismLauncher·MultiMC·CurseForge)는 그대로 두어 탐지 근거를 남긴다.
    t = t.replace(/((?:ModrinthApp|com\.modrinth\.theseus)[\\/]profiles[\\/])([^\\/\r\n"'<>|:*?]+)/gi, function (m, p1, name) {
      if (/^\[인스턴스\]$/.test(name)) return m;
      bump('instance');
      return p1 + '[인스턴스]';
    });
    t = t.replace(/((?:PrismLauncher|MultiMC)[\\/]instances[\\/])([^\\/\r\n"'<>|:*?]+)/gi, function (m, p1, name) {
      if (/^\[인스턴스\]$/.test(name)) return m;
      bump('instance');
      return p1 + '[인스턴스]';
    });
    t = t.replace(/(curseforge[\\/]minecraft[\\/]Instances[\\/])([^\\/\r\n"'<>|:*?]+)/gi, function (m, p1, name) {
      if (/^\[인스턴스\]$/.test(name)) return m;
      bump('instance');
      return p1 + '[인스턴스]';
    });

    // --- 2. Windows 사용자 폴더 --------------------------------------------
    // C:\Users\홍길동\... , C:/Users/김철수/...
    t = t.replace(/([A-Za-z]:[\\/]Users[\\/])([^\\/\s"'<>|:]+)/gi, function (m, p1, user) {
      if (/^\[사용자\]$/.test(user)) return m;
      bump('user');
      return p1 + '[사용자]';
    });
    // JSON 처럼 백슬래시가 두 번 찍힌 경우: C:\\Users\\홍길동\\
    t = t.replace(/([A-Za-z]:\\\\Users\\\\)([^\\\s"'<>|:]+)/gi, function (m, p1, user) {
      if (/^\[사용자\]$/.test(user)) return m;
      bump('user');
      return p1 + '[사용자]';
    });
    // C:\Documents and Settings\홍길동
    t = t.replace(/(Documents and Settings[\\/])([^\\/\s"'<>|:]+)/gi, function (m, p1, user) {
      if (/^\[사용자\]$/.test(user)) return m;
      bump('user');
      return p1 + '[사용자]';
    });

    // --- 3. macOS / Linux 홈 폴더 ------------------------------------------
    t = t.replace(/(\/Users\/)([^\/\s"'<>|:]+)/g, function (m, p1, user) {
      if (/^\[사용자\]$/.test(user)) return m;
      bump('user');
      return p1 + '[사용자]';
    });
    t = t.replace(/(\/home\/)([^\/\s"'<>|:]+)/g, function (m, p1, user) {
      if (/^\[사용자\]$/.test(user)) return m;
      bump('user');
      return p1 + '[사용자]';
    });

    // --- 4. 한글이 들어간 나머지 경로 --------------------------------------
    // D:\학교\마크\mods\foo.jar  →  D:\[경로]\mods\foo.jar
    t = t.replace(/([A-Za-z]:[\\/])([^\s"'<>|*?]+)/g, function (m, drive, rest) {
      if (!HANGUL.test(rest)) return m;
      var parts = rest.split(/([\\/])/);
      var changed = false;
      var out = [];
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (p === '\\' || p === '/') { out.push(p); continue; }
        if (HANGUL.test(p) && !PLACEHOLDER.test(p)) { out.push('[경로]'); changed = true; }
        else out.push(p);
      }
      if (!changed) return m;
      var res = drive + out.join('');
      res = res.replace(/(\[경로\][\\/]){2,}/g, function (mm) { return '[경로]' + mm.charAt(mm.length - 1); });
      bump('path');
      return res;
    });

    // /mnt/문서/마크/logs/latest.log  →  /mnt/[경로]/logs/latest.log
    t = t.replace(/(^|[^\w:.\/])(\/(?:[^\s"'<>|:*?\/]+\/)*[^\s"'<>|:*?\/]+)/g, function (m, pre, pth) {
      if (!HANGUL.test(pth)) return m;
      var parts = pth.split('/');
      var changed = false;
      var out = parts.map(function (p) {
        if (HANGUL.test(p) && !PLACEHOLDER.test(p)) { changed = true; return '[경로]'; }
        return p;
      });
      if (!changed) return m;
      var res = out.join('/').replace(/(\/\[경로\]){2,}/g, '/[경로]');
      bump('path');
      return pre + res;
    });

    // --- 5. UUID -------------------------------------------------------------
    t = t.replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, function () {
      bump('uuid');
      return '[UUID]';
    });
    t = t.replace(/\b(uuid\s*[:=]\s*)[0-9a-fA-F]{32}\b/gi, function (m, p1) {
      bump('uuid');
      return p1 + '[UUID]';
    });

    // --- 6. 서버 주소 --------------------------------------------------------
    // host.name/1.2.3.4:25565  (마크가 서버 접속 로그에 찍는 형식)
    t = t.replace(/\b([a-zA-Z0-9](?:[a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9\-]{1,63})+)\/(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, function () {
      bump('host');
      return '[서버주소]';
    });
    // Connecting to mc.example.kr, 25565 / UnknownHostException: ...
    t = t.replace(/(\b(?:Connecting to|Connected to|Connection to|UnknownHostException:|ConnectException:|Server host|server address|서버 주소)\s*[:=]?\s*)([a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)+)(?::\d{1,5})?/gi, function (m, p1, host) {
      if (/^\[/.test(host)) return m;
      if (/\.(?:jar|json|log|txt|class|java|png|zip|mca|toml)$/i.test(host)) return m;
      bump('host');
      return p1 + '[서버주소]';
    });

    // --- 7. IPv4 -------------------------------------------------------------
    // 실제 IPv4(사설·루프백 포함)는 항상 [IP]로 가리고, 4자리 버전 문자열만 그대로 둔다.
    t = t.replace(/(^|[^\d.])((?:\d{1,3}\.){3}\d{1,3})(?![\d.])/g, function (m, pre, ip, offset, full) {
      var parts = ip.split('.');
      for (var i = 0; i < parts.length; i++) {
        if (parseInt(parts[i], 10) > 255) return m;
      }
      if (isSpecialIp(parts)) {
        bump('ip');
        return pre + '[IP]';
      }
      var ipStart = offset + pre.length;
      var cut = Math.max(0, ipStart - 40);
      var before = (cut > 0 && /[A-Za-z0-9]/.test(full.charAt(cut - 1)) ? 'x' : '') + full.slice(cut, ipStart);
      var after = full.slice(ipStart + ip.length, ipStart + ip.length + 12);
      if (isVersionContext(before) || isVersionSuffix(after) || looksLikeVersion(parts)) return m;
      bump('ip');
      return pre + '[IP]';
    });

    // --- 8. 긴 토큰( JWT / 32자 이상 hex ) -----------------------------------
    t = t.replace(/\beyJ[A-Za-z0-9_\-]{10,}(?:\.[A-Za-z0-9_\-]{4,}){0,2}\b/g, function () {
      bump('token');
      return '[토큰]';
    });
    t = t.replace(/\b[0-9a-fA-F]{32,64}\b/g, function () {
      bump('token');
      return '[토큰]';
    });

    var total = counts.user + counts.path + counts.instance + counts.ip + counts.uuid + counts.token + counts.host;
    return { text: t, counts: counts, total: total };
  }

  function mask(input) {
    return maskText(input);
  }

  var api = {
    mask: mask,
    maskText: maskText
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.MCMask = api;
})(typeof window !== 'undefined' ? window : this);
