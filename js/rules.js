/*!
 * 마크 오류 분석기 — 한국어 진단 규칙 엔진 (v3 · 합니다체)
 * 크래시 리포트 · latest.log 모델(MCParser.parse 결과)을 받아 원인/해결법 finding 목록을 만든다.
 */
(function (root) {
  'use strict';

  /* ------------------------------------------------------------------ *
   *  공통 상수 · 헬퍼
   * ------------------------------------------------------------------ */
  var STOP_WORDS = {
    api: 1, core: 1, lib: 1, library: 1, mod: 1, mods: 1, client: 1, common: 1,
    fabric: 1, forge: 1, neoforge: 1, minecraft: 1, compat: 1, utils: 1, util: 1,
    addon: 1, port: 1, edition: 1, extra: 1, base: 1, framework: 1, runtime: 1,
    loader: 1, mixin: 1, plugin: 1, java: 1, edition2: 1
  };

  var VANILLA_CLS = /^(?:java|javax|jdk|sun|com\.sun|net\.minecraft|com\.mojang|org\.spongepowered|org\.lwjgl|org\.apache|org\.slf4j|org\.log4j|it\.unimi|cpw\.mods|net\.minecraftforge|net\.neoforged|net\.fabricmc|com\.google|com\.electronwill|org\.objectweb|org\.jetbrains|kotlin|scala|org\.joml|ca\.moli\.blaze3d|com\.github)\./;

  var LINK = {
    modrinth: function (q) { return 'https://modrinth.com/mods?q=' + encodeURIComponent(q); },
    fabricApi: 'https://modrinth.com/mod/fabric-api',
    iris: 'https://modrinth.com/mod/iris',
    sodium: 'https://modrinth.com/mod/sodium',
    embeddium: 'https://modrinth.com/mod/embeddium',
    fabricInstaller: 'https://fabricmc.net/use/installer/',
    quiltInstaller: 'https://quiltmc.org/en/install/',
    adoptium: function (v) { return 'https://adoptium.net/temurin/releases/?version=' + encodeURIComponent(v); },
    msOpenJdk: 'https://learn.microsoft.com/java/openjdk/download',
    nvidia: 'https://www.nvidia.com/ko-kr/drivers/',
    amd: 'https://www.amd.com/ko/support/download/drivers.html',
    intel: 'https://www.intel.com/content/www/us/en/download-center/home.html'
  };

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function fmt(n) { return Number(n).toLocaleString('ko-KR'); }
  function javaFromClassFile(n) { return n - 44; }

  /** 마인크래프트 버전별 최소 Java (Mojang 버전 메타데이터 기준, 2026년 12월). */
  function requiredJavaForMc(mc) {
    if (!mc) return null;
    var m = String(mc).match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
    if (!m) return null;
    var a = parseInt(m[1], 10);
    var b = m[2] !== undefined ? parseInt(m[2], 10) : 0;
    var c = m[3] !== undefined ? parseInt(m[3], 10) : 0;
    if (a >= 26) return 25;                 // 26.1 이상 (2026년 달력 버전)
    if (a === 1) {
      if (b >= 21) return 21;               // 1.20.5 ~ 1.21.11
      if (b === 20) return c >= 5 ? 21 : 17;
      if (b === 18 || b === 19) return 17;
      if (b === 17) return 16;
      return 8;                             // 1.16.5 이하
    }
    return null;
  }

  var JAVA_TABLE = [
    { cls: 52, java: 8, mc: '1.16.5 이하' },
    { cls: 60, java: 16, mc: '1.17 ~ 1.17.1' },
    { cls: 61, java: 17, mc: '1.18 ~ 1.20.4' },
    { cls: 65, java: 21, mc: '1.20.5 ~ 1.21.11' },
    { cls: 69, java: 25, mc: '26.1 이상' }
  ];

  function confLabel(c) { return c >= 85 ? '높음' : c >= 65 ? '보통' : '낮음'; }

  function findLine(model, re) {
    for (var i = 0; i < model.lines.length; i++) if (re.test(model.lines[i])) return i;
    return -1;
  }

  function evOf(model, idcs, max) {
    var seen = {}, out = [];
    for (var k = 0; k < idcs.length; k++) {
      var idx = idcs[k];
      if (idx == null || idx < 0 || idx >= model.lines.length || seen[idx]) continue;
      seen[idx] = 1;
      var t = String(model.lines[idx]).replace(/\s+$/, '');
      if (t.length > 260) t = t.slice(0, 260) + '…';
      out.push({ line: idx + 1, text: t });
      if (max && out.length >= max) break;
    }
    out.sort(function (a, b) { return a.line - b.line; });
    return out;
  }

  function mk(ruleId, priority, category, title, description, confidence, difficulty, extra) {
    var f = {
      ruleId: ruleId, priority: priority, category: category, title: title, description: description,
      confidence: confidence, confidenceLabel: confLabel(confidence), difficulty: difficulty,
      suspects: [], missing: [], evidence: [], steps: [], notes: []
    };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) f[k] = extra[k];
    return f;
  }

  function modById(model, id) {
    for (var i = 0; i < model.mods.length; i++) if (model.mods[i].id === String(id).toLowerCase()) return model.mods[i];
    return null;
  }

  function suspectFromMod(mod, role) {
    return { id: mod.id, name: mod.name || null, version: mod.version || null, fileName: mod.fileName || null, role: role || '의심 모드' };
  }

  function toSuspects(entries, role) {
    var seen = {}, out = [];
    for (var i = 0; i < entries.length; i++) {
      var m = entries[i];
      if (!m || seen[m.id]) continue;
      seen[m.id] = 1;
      out.push(suspectFromMod(m, role));
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  런처별 안내 (Modrinth App · Prism Launcher · CurseForge · MultiMC · 공식)
   *  로그에서 탐지된 런처(model.info.launcher)에 맞춰 폴더·Java·RAM·백업 경로 문구를 고른다.
   * ------------------------------------------------------------------ */
  var LAUNCHER_TXT = {
    modrinth: {
      name: 'Modrinth App',
      modsPhrase: '인스턴스의 `mods` 폴더',
      modsFind: 'Modrinth App에서 인스턴스를 연 뒤 우측 `폴더 열기`로 연 폴더의 `mods`에서 확인합니다.',
      modsBody: 'Modrinth App에서 인스턴스를 연 뒤 우측 `폴더 열기`를 눌러 인스턴스 폴더를 엽니다. 그 안의 `mods` 폴더에 받은 `.jar` 파일을 압축을 풀지 않고 그대로 넣습니다. 인스턴스의 `콘텐츠` 탭에서 파일을 추가해도 됩니다.',
      ramWhere: 'Modrinth App에서 인스턴스를 연 뒤 `설정` → `Java 및 메모리`에서 `메모리 할당` 값을 바꿉니다.',
      jvmArgsWhere: 'Modrinth App에서는 인스턴스 → `설정` → `Java 및 메모리`의 `JVM 인수`에서 지웁니다.',
      javaTitle: 'Modrinth App: 인스턴스 Java 설정',
      javaBody: function (tj) { return 'Modrinth App에서 인스턴스 → `설정` → `Java 및 메모리`에서 Java 설치를 Java ' + tj + '로 지정하거나 자동 관리를 선택합니다.'; },
      loaderHint: 'Modrinth App에서는 인스턴스 → `설정`에서 로더 버전을 최신으로 고릅니다.',
      latestLog: 'Modrinth App에서 인스턴스를 연 뒤 `로그` 탭(또는 우측 `폴더 열기` → `logs\\latest.log`)을 열어',
      crashReports: 'Modrinth App에서 인스턴스 → 우측 `폴더 열기` → `crash-reports` 폴더에서 날짜가 가장 최근인 `crash-*.txt` 파일을 엽니다.',
      saves: '게임을 끄고 Modrinth App에서 인스턴스 → 우측 `폴더 열기` → `saves` 폴더의 해당 월드 폴더를 통째로 다른 곳에 복사합니다. 아래 작업은 되돌아가지 않을 수 있습니다.',
      savesBackups: 'Modrinth App에서 연 인스턴스 폴더의 `saves` → `{월드이름}` → `backups` 폴더에서 가장 최근 백업(zip 또는 폴더)을 풀어 월드 폴더에 덮어씁니다. 게임이 만든 자동 백업이 있으면 대부분 해결됩니다.',
      instanceVersion: 'Modrinth App 인스턴스 → `설정`에서 게임 버전을 다시 확인합니다.'
    },
    prism: {
      name: 'Prism Launcher',
      modsPhrase: '인스턴스의 `.minecraft/mods` 폴더',
      modsFind: 'Prism Launcher에서 인스턴스를 우클릭 → `편집` → `모드` 탭에서 확인하거나, 인스턴스 우클릭 → `폴더` → `.minecraft/mods`에서 확인합니다.',
      modsBody: 'Prism Launcher에서 인스턴스를 우클릭 → `편집` → `모드` 탭 → `파일 추가`로 받은 `.jar` 파일을 고르거나, 인스턴스 우클릭 → `폴더` → `.minecraft/mods` 폴더에 압축을 풀지 않고 그대로 넣습니다.',
      ramWhere: 'Prism Launcher에서 인스턴스를 우클릭 → `편집` → `설정` → `메모리`에서 `최대 메모리 할당`을 바꿉니다.',
      jvmArgsWhere: 'Prism Launcher에서는 인스턴스 우클릭 → `편집` → `설정` → `Java` → `JVM 인수`에서 지웁니다.',
      javaTitle: 'Prism Launcher: 인스턴스 Java 설정',
      javaBody: function (tj) { return 'Prism Launcher에서 인스턴스를 우클릭 → `편집` → `설정` → `Java`에서 `Java 설치`를 Java ' + tj + ' 경로로 지정합니다.'; },
      loaderHint: 'Prism Launcher에서는 인스턴스 우클릭 → `편집` → `버전`에서 로더 버전을 최신으로 고릅니다.',
      latestLog: 'Prism Launcher에서 인스턴스를 우클릭 → `폴더` → `Minecraft 폴더` → `logs\\latest.log`를 메모장으로 열어',
      crashReports: 'Prism Launcher에서 인스턴스를 우클릭 → `폴더` → `Minecraft 폴더` → `crash-reports` 폴더에서 날짜가 가장 최근인 `crash-*.txt` 파일을 엽니다.',
      saves: '게임을 끄고 Prism Launcher에서 인스턴스를 우클릭 → `폴더` → `Minecraft 폴더` → `saves` 폴더의 해당 월드 폴더를 통째로 다른 곳에 복사합니다. 아래 작업은 되돌아가지 않을 수 있습니다.',
      savesBackups: '인스턴스의 `.minecraft/saves/{월드이름}/backups` 폴더에서 가장 최근 백업(zip 또는 폴더)을 풀어 월드 폴더에 덮어씁니다. 게임이 만든 자동 백업이 있으면 대부분 해결됩니다.',
      instanceVersion: 'Prism Launcher에서 인스턴스 우클릭 → `편집` → `버전`에서 게임 버전을 다시 확인합니다.'
    },
    curseforge: {
      name: 'CurseForge',
      modsPhrase: '인스턴스(프로필)의 `mods` 폴더',
      modsFind: 'CurseForge 앱에서 프로필을 고르고 `⋯` → `폴더 열기`로 연 폴더의 `mods`에서 확인합니다.',
      modsBody: 'CurseForge 앱에서 프로필을 고르고 `⋯` → `폴더 열기`를 눌러 프로필 폴더를 엽니다. 그 안의 `mods` 폴더에 받은 `.jar` 파일을 압축을 풀지 않고 그대로 넣습니다.',
      ramWhere: 'CurseForge 앱에서 프로필을 고르고 `⋯` → `프로필 옵션` → `메모리 할당`(또는 앱 설정 → `Minecraft` → 할당된 메모리)에서 값을 바꿉니다.',
      jvmArgsWhere: 'CurseForge 앱에서는 프로필 `⋯` → `프로필 옵션`의 Java 인수 칸에서 지웁니다.',
      javaTitle: 'CurseForge: 프로필 Java 설정',
      javaBody: function (tj) { return 'CurseForge 앱에서 프로필 `⋯` → `프로필 옵션`의 Java 설정에서 Java ' + tj + ' 경로를 지정하거나 자동 관리를 선택합니다.'; },
      loaderHint: 'CurseForge 앱에서는 프로필의 로더 버전을 바꾸거나 프로필을 새로 만들어 다시 설치합니다.',
      latestLog: 'CurseForge 앱에서 프로필을 고르고 `⋯` → `폴더 열기` → `logs\\latest.log`를 메모장으로 열어',
      crashReports: 'CurseForge 앱에서 프로필을 고르고 `⋯` → `폴더 열기` → `crash-reports` 폴더에서 날짜가 가장 최근인 `crash-*.txt` 파일을 엽니다.',
      saves: '게임을 끄고 CurseForge 앱에서 프로필을 고르고 `⋯` → `폴더 열기` → `saves` 폴더의 해당 월드 폴더를 통째로 다른 곳에 복사합니다. 아래 작업은 되돌아가지 않을 수 있습니다.',
      savesBackups: '프로필 폴더의 `saves/{월드이름}/backups` 폴더에서 가장 최근 백업(zip 또는 폴더)을 풀어 월드 폴더에 덮어씁니다. 게임이 만든 자동 백업이 있으면 대부분 해결됩니다.',
      instanceVersion: 'CurseForge 앱에서 프로필 `⋯` → `프로필 옵션`에서 게임 버전을 다시 확인합니다.'
    },
    multimc: {
      name: 'MultiMC',
      modsPhrase: '인스턴스의 `.minecraft/mods` 폴더',
      modsFind: 'MultiMC에서 인스턴스를 우클릭 → `인스턴스 편집` → `모드` 탭에서 확인하거나, 인스턴스 우클릭 → `폴더` → `.minecraft/mods`에서 확인합니다.',
      modsBody: 'MultiMC에서 인스턴스를 우클릭 → `인스턴스 편집` → `모드` 탭에서 추가하거나, 인스턴스 우클릭 → `폴더` → `.minecraft/mods` 폴더에 받은 `.jar` 파일을 압축을 풀지 않고 그대로 넣습니다.',
      ramWhere: 'MultiMC에서 인스턴스를 우클릭 → `인스턴스 편집` → `설정` → `메모리`에서 `최대 메모리 할당`을 바꿉니다.',
      jvmArgsWhere: 'MultiMC에서는 인스턴스 우클릭 → `인스턴스 편집` → `설정` → `Java` → `JVM 인수`에서 지웁니다.',
      javaTitle: 'MultiMC: 인스턴스 Java 설정',
      javaBody: function (tj) { return 'MultiMC에서 인스턴스를 우클릭 → `인스턴스 편집` → `설정` → `Java`에서 `Java 설치`를 Java ' + tj + ' 경로로 지정합니다.'; },
      loaderHint: 'MultiMC에서 인스턴스 우클릭 → `인스턴스 편집` → `버전`에서 로더 버전을 최신으로 고릅니다.',
      latestLog: 'MultiMC에서 인스턴스를 우클릭 → `폴더` → `Minecraft 폴더` → `logs\\latest.log`를 메모장으로 열어',
      crashReports: 'MultiMC에서 인스턴스를 우클릭 → `폴더` → `Minecraft 폴더` → `crash-reports` 폴더에서 날짜가 가장 최근인 `crash-*.txt` 파일을 엽니다.',
      saves: '게임을 끄고 MultiMC에서 인스턴스를 우클릭 → `폴더` → `Minecraft 폴더` → `saves` 폴더의 해당 월드 폴더를 통째로 다른 곳에 복사합니다. 아래 작업은 되돌아가지 않을 수 있습니다.',
      savesBackups: '인스턴스의 `.minecraft/saves/{월드이름}/backups` 폴더에서 가장 최근 백업(zip 또는 폴더)을 풀어 월드 폴더에 덮어씁니다. 게임이 만든 자동 백업이 있으면 대부분 해결됩니다.',
      instanceVersion: 'MultiMC에서 인스턴스 우클릭 → `인스턴스 편집` → `버전`에서 게임 버전을 다시 확인합니다.'
    },
    official: {
      name: '공식 런처',
      modsPhrase: 'mods 폴더',
      modsFind: '`%APPDATA%\\.minecraft\\mods` 폴더에서 확인합니다.',
      modsBody: '`%APPDATA%\\.minecraft\\mods`(런처를 쓰면 해당 인스턴스의 `mods` 폴더)에 받은 `.jar` 파일을 넣습니다. 압축은 풀지 말고, zip 안에 들어 있는 파일 이름을 바꾸지 않습니다.',
      ramWhere: '공식 런처: 설치(Installations) → 프로필의 ⋯ → 편집 → 추가 옵션(More Options) → JVM 인수 맨 앞의 `-Xmx` 값을 바꿉니다.',
      jvmArgsWhere: '공식 런처: 설치(Installations) → 프로필의 ⋯ → 편집 → 추가 옵션(More Options) → JVM 인수에서 지웁니다.',
      javaTitle: '공식 런처: Java 실행 파일을 기본(자동)으로 설정합니다',
      javaBody: function () { return '설치(Installations) → 프로필의 ⋯ → 편집 → 추가 옵션에서 `Java 실행 파일`이 직접 지정되어 있으면 비우거나 기본으로 되돌립니다. 공식 런처는 버전에 맞는 Java를 자동으로 받습니다(1.20.5~1.21.11은 Java 21, 26.1 이상은 Java 25).'; },
      loaderHint: '공식 런처에서는 설치 → 프로필 ⋯ → 편집에서 로더 버전을 바꿉니다.',
      latestLog: '`%APPDATA%\\.minecraft\\logs\\latest.log`를 메모장으로 열어',
      crashReports: '`%APPDATA%\\.minecraft\\crash-reports\\`에서 날짜가 가장 최근인 `crash-*.txt` 파일을 엽니다.',
      saves: '게임을 끄고 `%APPDATA%\\.minecraft\\saves\\{월드이름}` 폴더를 통째로 다른 곳에 복사합니다. 아래 작업은 되돌아가지 않을 수 있습니다.',
      savesBackups: '`saves\\{월드이름}\\backups` 폴더에서 가장 최근 백업(zip 또는 폴더)을 풀어 월드 폴더에 덮어씁니다. 게임이 만든 자동 백업이 있으면 대부분 해결됩니다.',
      instanceVersion: '런처에서 인스턴스의 게임 버전을 다시 확인합니다.'
    }
  };

  /** 탐지된 런처 문구 묶음. 탐지하지 못하면 null. */
  function L(model) {
    var k = model && model.info ? model.info.launcher : null;
    return k && LAUNCHER_TXT[k] ? LAUNCHER_TXT[k] : null;
  }

  /** 로그에 경로가 전혀 없어 런처를 모를 때 쓰는 공통 안내. */
  var L_ANY = {
    modsPhrase: 'mods 폴더',
    modsFind: 'mods 폴더에서 확인합니다. 런처를 쓰면 인스턴스 우클릭 → `폴더`(Modrinth App은 우측 `폴더 열기`)의 `mods` 폴더입니다.',
    modsBody: '`%APPDATA%\\.minecraft\\mods`(런처를 쓰면 해당 인스턴스의 `mods` 폴더)에 받은 `.jar` 파일을 넣습니다. 압축은 풀지 말고, zip 안에 들어 있는 파일 이름을 바꾸지 않습니다.',
    ramWhere: '런처에서 RAM 할당을 늘립니다. 공식 런처는 설치(Installations) → 프로필의 ⋯ → 편집 → 추가 옵션 → JVM 인수 맨 앞의 `-Xmx` 값을, Modrinth App은 인스턴스 → `설정` → `Java 및 메모리`, Prism Launcher는 인스턴스 우클릭 → `편집` → `설정` → `메모리`, CurseForge는 프로필 `⋯` → `프로필 옵션` → `메모리 할당`을 바꿉니다.',
    jvmArgsWhere: '런처의 JVM 인수에서 지웁니다. 공식 런처는 설치 → 편집 → 추가 옵션, Modrinth App은 인스턴스 → `설정` → `Java 및 메모리`, Prism Launcher는 인스턴스 우클릭 → `편집` → `설정` → `Java`에 있습니다.',
    latestLog: '`logs/latest.log`(런처라면 인스턴스의 `logs` 폴더)를 메모장으로 열어',
    crashReports: '`crash-reports` 폴더(런처라면 인스턴스의 `crash-reports`)에서 날짜가 가장 최근인 `crash-*.txt` 파일을 엽니다.',
    saves: '게임을 끄고 `saves` 폴더의 해당 월드 폴더를 통째로 다른 곳에 복사합니다. 아래 작업은 되돌아가지 않을 수 있습니다.',
    savesBackups: '`saves\\{월드이름}\\backups` 폴더에서 가장 최근 백업(zip 또는 폴더)을 풀어 월드 폴더에 덮어씁니다. 게임이 만든 자동 백업이 있으면 대부분 해결됩니다.',
    instanceVersion: '런처에서 인스턴스의 게임 버전을 다시 확인합니다.',
    loaderHint: 'Modrinth App·Prism Launcher·CurseForge에서는 인스턴스 설정 → Loader version에서 최신 버전을 선택합니다.'
  };

  function LT(model) { return L(model) || L_ANY; }

  /** mods 폴더 안내 단계 (제목·본문). */
  function modsFolderStep(model) {
    return { title: 'mods 폴더에 그대로 넣기', body: LT(model).modsBody };
  }

  /** RAM 할당 단계. */
  function ramStep(model, recG, curG) {
    var lt = LT(model);
    var tail = (curG ? ' 지금 ' + curG + 'G → 권장 ' + recG + 'G.' : '');
    return {
      title: (L(model) ? L(model).name + '에서 RAM 할당을 늘립니다' : '런처에서 RAM 할당을 늘립니다'),
      body: lt.ramWhere + ' 모드가 적으면 4G, 15개 이상이면 6G, 대형 모드팩이면 8G가 출발점입니다.' + tail,
      code: '-Xmx' + recG + 'G'
    };
  }

  /** Java 설정 단계. */
  function javaStep(model, tj) {
    var l = L(model);
    if (l) return { title: l.javaTitle, body: l.javaBody(tj) };
    if (L_ANY === LT(model)) {
      return { title: 'Prism·Modrinth App·CurseForge: 인스턴스 Java 경로 지정', body: '인스턴스 설정(Instance Settings) → Java에서 Java ' + tj + '를 선택합니다. 인스턴스마다 Java가 따로 설정될 수 있습니다.' };
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   *  의심 모드 점수 계산
   * ------------------------------------------------------------------ */
  function scoreMods(model) {
    var map = {};
    function ensure(mod) { if (!map[mod.id]) map[mod.id] = { mod: mod, score: 0, reasons: [] }; return map[mod.id]; }
    function plus(mod, pts, reason) {
      var e = ensure(mod); e.score += pts;
      if (e.reasons.indexOf(reason) === -1) e.reasons.push(reason);
    }

    model.mods.forEach(function (m) {
      ensure(m);
      var idLow = m.id.toLowerCase();
      var idN = norm(m.id);
      var words = String(m.name || '').toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 4 && !STOP_WORDS[w]; });
      var fileName = (m.fileName || '').toLowerCase();
      var jarHit = false, clsScore = 0;

      if ((model.mixin.fromMods || []).indexOf(idLow) !== -1) plus(m, 20, 'mixin-from');
      if ((model.mixin.configs || []).some(function (c) {
        var cn = norm(c);
        return cn === idN || (idN.length >= 4 && cn.indexOf(idN) === 0) || (cn.length >= 4 && idN.indexOf(cn) === 0);
      })) plus(m, 14, 'mixin-config');
      if ((model.suspected || []).some(function (s) { return s.id === idLow; })) plus(m, 18, 'suspected');

      var frames = model.frames || [];
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i];
        var jar = (f.jar || '').toLowerCase();
        if (jar && !jarHit) {
          var fm = fileName.replace(/%\d+!?/g, '');
          if (fileName && fileName.length > 4 && jar.indexOf(fileName) !== -1) { jarHit = true; plus(m, 8, 'jar'); }
          else if (fm.length > 4 && jar.indexOf(fm) !== -1) { jarHit = true; plus(m, 8, 'jar'); }
          else if (idLow.length >= 3 && jar.indexOf(idLow) !== -1) { jarHit = true; plus(m, 5, 'jar-name'); }
        }
        if (VANILLA_CLS.test(f.cls + '.')) continue;
        var weight = i < 10 ? 1 : 0.5;
        var segs = f.cls.toLowerCase().split('.');
        for (var s = 0; s < segs.length; s++) {
          var seg = segs[s].replace(/[^a-z0-9]/g, '');
          if (!seg) continue;
          if (idN.length >= 3 && seg === idN) clsScore += 4 * weight;
          else if (idN.length >= 5 && seg.indexOf(idN) === 0) clsScore += 1.5 * weight;
          for (var w = 0; w < words.length; w++) if (seg.indexOf(words[w]) !== -1) clsScore += 1.2 * weight;
        }
      }
      if (clsScore > 0) { var e = map[m.id]; e.score += Math.min(clsScore, 16); if (e.reasons.indexOf('class') === -1) e.reasons.push('class'); }
    });

    return Object.keys(map).map(function (k) { return map[k]; })
      .filter(function (e) { return e.score >= 3; })
      .sort(function (a, b) { return b.score - a.score; });
  }

  function topSuspects(model, n, role) {
    var scored = scoreMods(model);
    var out = [];
    for (var i = 0; i < scored.length && out.length < (n || 2); i++) out.push(suspectFromMod(scored[i].mod, role || '의심 모드'));
    return { list: out, scored: scored };
  }

  /* ------------------------------------------------------------------ *
   *  1. OutOfMemoryError
   * ------------------------------------------------------------------ */
  function ruleOom(model) {
    var exc = null;
    for (var i = 0; i < model.exceptions.length; i++) {
      if (/^java\.lang\.OutOfMemoryError$/.test(model.exceptions[i].cls)) { exc = model.exceptions[i]; break; }
    }
    if (!exc) return null;
    var msg = exc.message || '';
    var variant = /Metaspace/i.test(msg) ? 'metaspace' : /Direct buffer/i.test(msg) ? 'direct' : /GC overhead/i.test(msg) ? 'gc' : 'heap';
    var mem = model.info.memory;
    var modCount = model.info.modCount || 0;
    var curG = mem && mem.maxMiB ? Math.round(mem.maxMiB / 1024 * 10) / 10 : null;
    var recG = modCount >= 50 ? 8 : modCount >= 15 ? 6 : 4;
    if (curG) while (recG <= curG && recG < 8) recG += 2;

    var title, desc;
    if (variant === 'metaspace') {
      title = 'Java 메타스페이스가 부족합니다 — 모드가 너무 많거나 JVM 설정에 문제가 있습니다';
      desc = '`OutOfMemoryError: Metaspace`는 힙이 아니라 클래스·메타데이터를 담는 영역이 부족하다는 뜻입니다. 모드를 아주 많이 넣었거나 `-XX:MaxMetaspaceSize`를 너무 낮게 잡았을 때 발생합니다.';
    } else if (variant === 'direct') {
      title = '네이티브(다이렉트) 메모리가 부족합니다';
      desc = '`OutOfMemoryError: Direct buffer memory`는 Java 힙 밖의 네이티브 메모리가 부족하다는 뜻입니다. 보통 렌더 거리·리소스팩·쉐이더가 GPU·네이티브 메모리를 많이 사용할 때 발생합니다.';
    } else if (variant === 'gc') {
      title = '메모리가 부족해 가비지 컬렉션만 반복하다 멈췄습니다 (GC overhead limit)';
      desc = '`OutOfMemoryError: GC overhead limit exceeded`는 힙이 거의 꽉 차서 가비지 컬렉션만 반복하다가 게임이 멈춘 상태입니다. 힙을 조금만 늘리면 대부분 해결됩니다.';
    } else {
      title = '메모리(Java 힙)가 부족해 게임이 멈췄습니다';
      desc = '로그에 `OutOfMemoryError: Java heap space`가 기록되었습니다. 게임에 할당된 RAM(힙)이 부족해 월드를 불러오거나 화면을 그리다 멈춘 상태입니다.' +
        (mem && mem.maxMiB ? ' 이 실행의 최대 힙은 **' + fmt(mem.maxMiB) + ' MiB(약 ' + curG + ' GB)**였습니다.' : '');
    }

    var steps = [];
    if (variant === 'metaspace') {
      steps = [
        { title: 'JVM 인수에서 메타스페이스 제한을 해제합니다', body: '런처 추가 옵션(JVM 인수)에 `-XX:MaxMetaspaceSize=...`가 직접 적혀 있으면 지웁니다. 적지 않으면 Java가 필요에 맞게 늘립니다. ' + LT(model).jvmArgsWhere },
        { title: '모드 수를 줄입니다', body: '모드가 수백 개면 클래스도 그만큼 많아집니다. 사용하지 않는 모드를 빼고, 같은 기능의 최적화·HUD 모드가 겹치지 않는지 확인합니다.', code: null },
        { title: '최신 64비트 Java를 사용합니다', body: '`java -version` 결과에 `64-Bit Server VM`이 보이는지 확인하고, 버전에 맞는 최신 Java를 사용합니다. ' + (L(model) ? L(model).name + '에서도 인스턴스의 Java를 자동으로 두는 것이 안전합니다.' : '공식 런처의 기본 Java(버전에 맞는 Java 21·25)를 사용합니다.'), code: 'java -version' },
        { title: '그래도 반복되면', body: '최근에 추가한 모드를 빼고 테스트해 특정 모드가 클래스를 계속 새로 만드는지 확인합니다.' }
      ];
    } else if (variant === 'direct') {
      steps = [
        { title: '렌더 거리와 그래픽 설정을 낮춥니다', body: 'Options → Video Settings에서 렌더 거리를 12청크 이하로, 그래픽은 Fancy 이하로 낮춥니다.' },
        { title: '고해상도 리소스팩과 쉐이더를 끕니다', body: '512x 이상 리소스팩이나 고사양 쉐이더는 네이티브 메모리를 많이 사용합니다. 잠시 끄고 실행합니다.' },
        { title: '그래픽 드라이버를 최신으로', body: 'NVIDIA·AMD·Intel 공식 사이트에서 최신 드라이버를 설치합니다.' },
        { title: '힙을 과하게 잡지 않았는지 확인합니다', body: 'RAM을 12G 이상 주면 남은 시스템 메모리가 줄어 오히려 네이티브 메모리가 부족해질 수 있습니다. 8G 이하로 둡니다.' }
      ];
    } else {
      steps = [
        ramStep(model, recG, curG),
        { title: 'PC 전체 RAM의 절반 이상은 주지 않습니다', body: 'Windows와 그래픽 드라이버도 RAM을 사용합니다. 16GB PC라면 8G, 8GB PC라면 4~5G가 안전한 상한입니다. 12G 이상 주면 오히려 시스템이 느려지거나 게임이 멈출 수 있습니다.' },
        { title: '64비트 Java인지 확인합니다', body: '`java -version` 결과에 `64-Bit Server VM`이 보여야 합니다. 32비트 Java는 4GB 넘게 사용할 수 없습니다. ' + (L(model) ? L(model).name + '에서 자동으로 받는 Java도 64비트입니다.' : '공식 런처 기본 Java는 자동으로 64비트입니다.'), code: 'java -version' },
        { title: '백그라운드·리소스팩·쉐이더를 줄입니다', body: '브라우저 탭, 디스코드, 녹화 프로그램을 닫고 고해상도 리소스팩·쉐이더·32청크 이상 렌더 거리를 잠시 끕니다.' },
        { title: '그래도 반복되면 모드 메모리 누수를 확인합니다', body: '최근에 추가한 모드를 빼고 테스트합니다. 게임 중 F3 화면의 Mem 사용률이 로딩 직후부터 90% 이상으로 계속 차오르면 모드 쪽 메모리 누수를 의심합니다.' }
      ];
    }

    var evIdx = [exc.line];
    var frameCount = 0;
    for (var j = 0; j < model.frames.length; j++) {
      if (model.frames[j].excIndex === exc.index && frameCount < 2) { evIdx.push(model.frames[j].line); frameCount++; }
    }
    var memLine = findLine(model, /Memory:\s*\d+ bytes/);
    if (memLine >= 0) evIdx.push(memLine);

    return mk('oom', 100, '메모리', title, desc, 95, '쉬움', {
      evidence: evOf(model, evIdx, 6),
      steps: steps,
      notes: variant === 'heap' && modCount >= 40 ? ['모드 ' + modCount + '개가 설치되어 있습니다. 대형 모드팩은 6~8G가 필요할 수 있습니다.'] : []
    });
  }

  /* ------------------------------------------------------------------ *
   *  2. UnsupportedClassVersionError (Java 버전)
   * ------------------------------------------------------------------ */
  function ruleJavaVersion(model) {
    var exc = null;
    for (var i = 0; i < model.exceptions.length; i++) {
      var e = model.exceptions[i];
      if (/UnsupportedClassVersionError/.test(e.cls) || /Unsupported major\.minor version/.test(e.message || '')) { exc = e; break; }
    }
    if (!exc) return null;
    var needCls = null, curCls = null;
    var m = (exc.message || '').match(/class file version (\d+)(?:\.\d+)?\)?,\s*this version of the Java Runtime only recognizes class file versions up to (\d+)/i);
    if (m) { needCls = parseInt(m[1], 10); curCls = parseInt(m[2], 10); }
    else {
      var m2 = (exc.message || '').match(/Unsupported major\.minor version (\d+)/);
      if (m2) needCls = parseInt(m2[1], 10);
    }
    var needJava = needCls ? javaFromClassFile(needCls) : null;
    var curJava = curCls ? javaFromClassFile(curCls) : (model.info.javaMajor || null);
    var mc = model.info.minecraft;
    var mcReq = requiredJavaForMc(mc);
    var targetJava = needJava || mcReq || null;

    var title;
    if (targetJava && curJava && targetJava > curJava) title = 'Java ' + curJava + '로 실행되었는데 이 버전은 Java ' + targetJava + '이 필요합니다';
    else if (needJava) title = 'Java ' + needJava + '로 컴파일된 파일을 현재 Java로 읽지 못했습니다';
    else title = 'Java 버전이 맞지 않아 게임이 실행되지 않았습니다';

    var parts = [];
    if (needCls) parts.push('`UnsupportedClassVersionError`는 게임·로더·모드가 **더 최신 Java로 컴파일**되었는데 지금 실행에 **더 오래된 Java**가 사용되었다는 뜻입니다. 이 로그는 class file ' + needCls + '(Java ' + needJava + ')로 컴파일된 클래스를 현재 런타임(class file ' + (curCls || '?') + ' = Java ' + curJava + ')이 읽지 못했습니다.');
    else parts.push('`UnsupportedClassVersionError`는 실행 중인 Java가 이 게임·모드가 요구하는 버전보다 낮다는 뜻입니다.');
    if (mc && mcReq) parts.push('Minecraft ' + mc + '은(는) Java ' + mcReq + ' 이상이 필요합니다.' + (curJava ? ' 지금 실행된 Java는 ' + curJava + '입니다.' : ''));

    var hi = [];
    for (var t = 0; t < JAVA_TABLE.length; t++) {
      if (JAVA_TABLE[t].cls === needCls || (targetJava && JAVA_TABLE[t].java === targetJava) || (curCls && JAVA_TABLE[t].cls === curCls)) hi.push(t);
    }
    var table = {
      caption: '버전별 필요 Java — Mojang 버전 메타데이터 기준',
      columns: ['클래스 파일', 'Java', 'Minecraft 버전'],
      rows: JAVA_TABLE.map(function (r) { return [String(r.cls), 'Java ' + r.java, r.mc]; }),
      highlight: hi
    };

    var tj = targetJava || 21;
    var javaInstallStep = { title: 'Java ' + tj + ' 설치', body: '이미 Java ' + tj + '가 있는데도 이 오류가 났다면 런처가 다른(오래된) Java를 사용하고 있다는 뜻입니다. 없다면 Microsoft Build of OpenJDK 또는 Eclipse Temurin ' + tj + '를 설치합니다.', link: { label: 'Temurin Java ' + tj + ' 받기', url: LINK.adoptium(tj) } };
    var installerStep = { title: 'Fabric·Forge 설치 프로그램도 같은 Java로 실행합니다', body: '설치 프로그램(.jar)을 오래된 Java로 열면 프로필이 잘못 만들어질 수 있습니다. Java ' + tj + '를 기본으로 설치하고 설치 프로그램을 다시 실행합니다.' };
    var confirmStep = { title: '확인', body: '다음 크래시 리포트의 `Java Version:` 줄이 Java ' + tj + ' 계열로 바뀌었는지 확인합니다. 바뀌지 않았다면 런처가 아직 다른 Java를 보고 있는 것입니다.' };
    var steps;
    if (L(model)) {
      // 로그에서 런처를 알아냈으면 그 런처의 설정 화면으로 안내한다.
      steps = [javaStep(model, tj), javaInstallStep, installerStep, confirmStep];
    } else {
      steps = [
        { title: '공식 런처: Java 실행 파일을 기본(자동)으로 설정합니다', body: L_ANY.officialJavaBody || '설치(Installations) → 프로필의 ⋯ → 편집 → 추가 옵션에서 `Java 실행 파일`이 직접 지정되어 있으면 비우거나 기본으로 되돌립니다. 공식 런처는 버전에 맞는 Java를 자동으로 받습니다(1.20.5~1.21.11은 Java 21, 26.1 이상은 Java 25).' },
        javaInstallStep,
        javaStep(model, tj),
        installerStep,
        confirmStep
      ];
    }

    var evIdx = [exc.line];
    var jl = findLine(model, /Java Version:|Java is /);
    if (jl >= 0) evIdx.push(jl);
    var wl = findLine(model, /requires Java|single class file|Java \d+ .{0,30}required/i);
    if (wl >= 0) evIdx.push(wl);

    return mk('java-version', 98, 'Java · 실행 환경', title, parts.join(' '), 97, '쉬움', {
      evidence: evOf(model, evIdx, 5),
      steps: steps,
      table: table,
      notes: needJava && mcReq && needJava > mcReq ? ['이 클래스는 Java ' + needJava + '로 컴파일되었지만 Minecraft ' + mc + '의 최소 요구는 Java ' + mcReq + '입니다. 로더·모드 쪽이 더 새로운 Java를 요구하는 경우입니다.'] : []
    });
  }

  /* ------------------------------------------------------------------ *
   *  3. Fabric 의존성 (누락 · 버전 불일치)
   * ------------------------------------------------------------------ */
  function genericFabricResolution(model) {
    var evIdx = [];
    for (var i = 0; i < model.lines.length; i++) {
      if (/Incompatible mods found|Mod resolution failed|Mod resolution encountered|More details:|A potential solution|requires .{0,80}which is missing/i.test(model.lines[i])) evIdx.push(i);
      if (evIdx.length > 8) break;
    }
    var lt = model.info.loaderLabel || 'Fabric';
    var mc = model.info.minecraft || '현재 버전';
    var steps = [
      { title: '로그의 `A potential solution` / `More details` 줄을 읽습니다', body: lt + ' Loader가 문제가 된 모드와 빠진 모드를 직접 적어 줍니다. 아래 "근거 로그"에서 그 줄을 확인합니다.' },
      { title: '빠진 모드 설치', body: '`requires ... which is missing!`에 적힌 모드를 Modrinth에서 Minecraft ' + mc + '·' + lt + '용으로 받아 ' + LT(model).modsPhrase + '에 넣습니다.', link: { label: 'Modrinth에서 ' + lt + ' ' + (model.info.minecraft || '') + ' 모드 찾기', url: LINK.modrinth(lt + ' ' + (model.info.minecraft || '')) } },
      { title: '버전 맞추기', body: '모드가 요구하는 버전 범위와 받은 파일 버전이 맞는지 jar 파일 이름으로 확인합니다. `+mc1.21.4`처럼 마크 버전이 적혀 있습니다.' },
      { title: '최근에 추가·업데이트한 모드 빼 보기', body: '오류가 나기 직전에 바꾼 모드를 하나씩 빼서 어떤 모드가 문제인지 좁힙니다.' }
    ];
    return mk('fabric-resolution-failed', 88, (lt === 'Quilt' ? 'Quilt' : 'Fabric') + ' · 모드 의존성', lt + ' 모드 구성이 서로 맞지 않아 게임이 시작되지 않았습니다', '`' + (lt === 'Quilt' ? 'Mod resolution encountered an incompatible mod set!' : 'Incompatible mods found!') + '`는 ' + LT(model).modsPhrase + '의 모드끼리 요구 버전·의존성이 맞지 않는다는 뜻입니다. 아래 근거 로그의 `requires ... which is missing!` 줄이 정확한 이유를 알려 줍니다.', 80, '쉬움', {
      evidence: evOf(model, evIdx, 7), steps: steps
    });
  }

  function ruleFabricRequirements(model) {
    var out = [];
    var reqs = model.fabricReqs || [];
    if (!reqs.length) {
      if (/Incompatible mods found|Mod resolution failed|Mod resolution encountered|Some of your mods are incompatible/i.test(model.text)) out.push(genericFabricResolution(model));
      return out;
    }
    var depReqs = [], verReqs = [];
    reqs.forEach(function (r) {
      if (r.depId === 'minecraft' || r.depId === 'fabricloader' || r.depId === 'fabric-loader' || r.depId === 'quilt_loader' || r.depId === 'fabric_loader' || r.depId === 'java') verReqs.push(r);
      else depReqs.push(r);
    });

    // --- 누락된 의존 모드 ---
    if (depReqs.length) {
      var order = [], groups = {};
      depReqs.forEach(function (r) {
        if (!groups[r.depId]) { groups[r.depId] = []; order.push(r.depId); }
        groups[r.depId].push(r);
      });
      var primary = order[0];
      var isFabricApi = /^fabric-?api$|^fabric_api$/.test(primary);
      var missing = order.map(function (id) {
        var rs = groups[id];
        return {
          id: id,
          name: rs[0].depName || null,
          range: rs.map(function (x) { return x.range; }).filter(Boolean).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(' / ') || null,
          requiredBy: rs.map(function (x) { return x.name + ' (' + (x.id || '?') + ')'; }).join(', ')
        };
      });
      var reqMods = [];
      depReqs.forEach(function (r) { if (r.id && !reqMods.some(function (m) { return m.id === r.id; })) reqMods.push({ id: r.id, name: r.name, version: r.version, fileName: null }); });
      var suspects = toSuspects(reqMods, '요구한 모드');

      var title;
      var presentDep = missing.length === 1 ? modById(model, primary) : null;
      if (isFabricApi) title = 'Fabric API가 빠져 있습니다';
      else if (presentDep) title = '의존 모드 버전이 맞지 않습니다 — ' + (missing[0].name ? missing[0].name + ' (' + primary + ')' : primary);
      else if (missing.length === 1) title = (missing[0].name ? missing[0].name + ' (' + primary + ') ' : primary + ' ') + '모드가 빠져 있습니다';
      else title = '필요한 모드 ' + missing.length + '개가 빠져 있습니다 — ' + order.slice(0, 2).join(', ') + (order.length > 2 ? ' 외' : '');

      var who = reqMods.map(function (m) { return '**' + m.name + '** (' + m.id + (m.version ? ' ' + m.version : '') + ')'; }).join(', ');
      var ltLabel = model.info.loaderLabel || 'Fabric';
      var desc = who + ' 모드가 ' + missing.map(function (d) { return '**' + d.id + '**' + (d.range ? ' ' + d.range + ' 버전' : ''); }).join(', ') + '을(를) 요구하는데 ' +
        (presentDep ? LT(model).modsPhrase + '에 있는 버전(' + (presentDep.version || '알 수 없음') + ')이 기준에 맞지 않습니다.' : LT(model).modsPhrase + '에 없습니다.') +
        ' ' + ltLabel + ' 로더는 의존 모드가 하나라도 빠지거나 버전이 맞지 않으면 게임을 아예 시작하지 않습니다.';

      var steps = [];
      missing.slice(0, 4).forEach(function (d) {
        var isApi = /^fabric-?api$|^fabric_api$/.test(d.id);
        steps.push({
          title: (d.name ? d.name + ' (' + d.id + ') ' : d.id + ' ') + '설치',
          body: isApi
            ? 'Fabric API는 거의 모든 Fabric 모드가 사용하는 기본 라이브러리입니다. Minecraft ' + (model.info.minecraft || '현재 버전') + '에 맞는 파일을 Modrinth에서 받습니다.'
            : 'Modrinth에서 `' + d.id + '`를 검색해 Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + ltLabel + '용 파일을 받습니다.' + (d.name ? ' 화면에 `' + d.name + '`(이)라고 표시될 수 있습니다.' : '') + (d.range ? ' 요구 버전: ' + d.range : ''),
          link: { label: isApi ? 'Fabric API (Modrinth)' : 'Modrinth에서 ' + d.id + ' 찾기', url: isApi ? LINK.fabricApi : LINK.modrinth(d.id) }
        });
      });
      steps.push(modsFolderStep(model));
      steps.push({ title: '요구 버전 맞추기', body: '설치한 모드가 ' + (missing[0].range ? missing[0].range + ' 버전을 만족' : '요구 버전을 만족') + '해야 합니다. jar 파일 이름에 `+mc<게임 버전>` 형식으로 적힌 버전이 인스턴스의 Minecraft ' + (model.info.minecraft || '현재 버전') + '과 같은지 확인합니다.' });
      steps.push({ title: '런처로 모드를 관리한다면', body: (L(model) && model.info.launcher !== 'official' ? '지금 로그는 ' + L(model).name + '에서 실행된 것입니다. ' : '') + 'Modrinth App·Prism Launcher·CurseForge에서는 모드 상세 페이지의 "필요한 모드(Dependencies)"를 함께 설치하면 자동으로 챙겨 줍니다.' });

      var evIdx = depReqs.slice(0, 5).map(function (r) { return r.line; });
      var inc = findLine(model, /Incompatible mods found/);
      if (inc >= 0) evIdx.push(inc);
      var sol = findLine(model, /A potential solution has been determined/);
      if (sol >= 0) evIdx.push(sol);

      out.push(mk('fabric-missing-dependency', 96, 'Fabric · 모드 의존성', title, desc, 96, '쉬움', {
        suspects: suspects, missing: missing, evidence: evOf(model, evIdx, 8), steps: steps,
        notes: missing.length > 1 ? ['한 모드가 여러 모드를 요구할 수 있습니다. 빠진 모드를 모두 설치해야 실행됩니다.'] : []
      }));
    }

    // --- 마인크래프트/로더/Java 버전 불일치 ---
    if (verReqs.length) {
      var r0 = verReqs[0];
      var names = verReqs.map(function (r) { return r.name + ' (' + r.id + ')'; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', ');
      var mods0 = [];
      verReqs.forEach(function (r) { if (r.id && !mods0.some(function (m) { return m.id === r.id; })) mods0.push({ id: r.id, name: r.name, version: r.version, fileName: null }); });
      var sus = toSuspects(mods0, '요구한 모드');
      var depName = r0.depId;
      var mc = model.info.minecraft;
      var lv = model.info.loaderVersion;
      var ltype = model.info.loaderLabel || 'Fabric';
      var t2, d2, steps2, table2 = null, ruleId = 'fabric-version-mismatch', prio = 95;

      if (depName === 'minecraft') {
        t2 = '모드가 요구하는 마인크래프트 버전이 다릅니다 — ' + r0.name;
        d2 = names + ' 모드는 마인크래프트 **' + r0.range + '**을(를) 요구하는데, 지금 인스턴스는 **' + (mc || '알 수 없음') + '**입니다. 이 모드를 ' + (mc || '현재 버전') + '용으로 받았는지, 인스턴스 버전을 잘못 고르지 않았는지 확인합니다.';
        steps2 = [
          { title: '현재 마크 버전용 파일 다시 받기', body: 'Modrinth에서 이 모드를 찾아 Versions 탭에서 Minecraft ' + (mc || '현재 버전') + ' · ' + ltype + '용 파일을 받습니다. 모드가 아직 ' + (mc || '이 버전') + '를 지원하지 않으면 최신 버전을 기다리거나 잠시 뺍니다.', link: { label: 'Modrinth에서 ' + r0.id + ' 찾기', url: LINK.modrinth(r0.id) } },
          { title: '인스턴스 버전과 모드팩 버전 확인', body: '모드팩을 ' + r0.range + '용으로 받았는데 인스턴스만 ' + (mc || '다른 버전') + '로 만든 경우가 흔합니다. ' + LT(model).instanceVersion },
          { title: '필요하면 인스턴스를 따로 만듭니다', body: '다른 모드들은 ' + (mc || '현재 버전') + '용이라면 ' + r0.range + '용 인스턴스를 따로 만들어 이 모드만 옮기는 것이 깔끔합니다.' },
          { title: 'A potential solution 줄 확인', body: '로그의 `A potential solution has been determined` 아래에 ' + ltype + ' Loader가 제안하는 해결책(설치할 모드·버전)이 적혀 있으니 그대로 따라도 됩니다.' }
        ];
      } else if (depName === 'fabricloader' || depName === 'fabric-loader' || depName === 'fabric_loader' || depName === 'quilt_loader') {
        t2 = t2 || (ltype + ' Loader 버전이 낮습니다 — ' + r0.name + '가 ' + r0.range + ' 이상을 요구합니다');
        d2 = names + ' 모드는 ' + (ltype) + ' Loader **' + r0.range + ' 이상**을 요구하는데, 지금 로더는 **' + (lv || '알 수 없음') + '**입니다.';
        steps2 = [
          ltype === 'Quilt'
            ? { title: 'Quilt Loader 업데이트', body: 'Quilt 공식 설치 프로그램으로 기존 인스턴스의 로더만 최신으로 업데이트합니다.', link: { label: 'Quilt 설치 프로그램', url: LINK.quiltInstaller } }
            : { title: ltype + ' Loader 업데이트', body: '공식 Fabric Installer 최신 파일을 받아 기존 인스턴스 선택 → Install로 로더만 업데이트합니다.', link: { label: 'Fabric Installer', url: LINK.fabricInstaller } },
          { title: '인스턴스에서 로더 버전 바꾸기', body: LT(model).loaderHint },
          { title: ltype === 'Quilt' ? 'Quilted Fabric API도 함께 업데이트' : 'Fabric API도 함께 업데이트', body: '로더를 올린 뒤 ' + (ltype === 'Quilt' ? 'Quilted Fabric API' : 'Fabric API') + '와 주요 모드도 최신 버전으로 맞춥니다.' },
          { title: '확인', body: '크래시 리포트의 `' + (ltype === 'Quilt' ? 'quilt_loader' : 'fabricloader') + ': ' + (ltype === 'Quilt' ? 'Quilt Loader' : 'Fabric Loader') + ' ...` 줄이 새 버전으로 바뀌었는지 확인합니다.' }
        ];
      } else if (depName === 'java') {
        t2 = '이 모드가 요구하는 Java 버전이 다릅니다 — ' + r0.name;
        d2 = names + ' 모드는 Java ' + r0.range + '을(를) 요구하는데, 지금 실행은 Java ' + (model.info.javaVersion || model.info.javaMajor || '알 수 없음') + '입니다.';
        steps2 = [
          { title: 'Java ' + r0.range + ' 설치', body: 'Eclipse Temurin 또는 Microsoft OpenJDK에서 Java ' + r0.range + '을(를) 설치합니다.', link: { label: 'Temurin 받기', url: LINK.adoptium(r0.range) } },
          { title: '런처 Java 경로 바꾸기', body: L(model) ? L(model).javaBody(r0.range) : '설치 → 프로필 편집 → 추가 옵션 → Java 실행 파일에서 새 Java를 지정(또는 기본 자동)합니다.' }
        ];
      } else {
        return out;
      }

      var evIdx2 = verReqs.slice(0, 4).map(function (r) { return r.line; });
      out.push(mk(ruleId, prio, 'Fabric · 모드 의존성', t2, d2, 94, '쉬움', {
        suspects: sus, evidence: evOf(model, evIdx2, 5), steps: steps2, table: table2
      }));
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  4. Forge / NeoForge ModLoadingException
   * ------------------------------------------------------------------ */
  function forgeGeneric(model) {
    var top = topSuspects(model, 2, '의심 모드');
    var suspects = top.list;
    var excLine = model.topException ? model.topException.line : -1;
    var failIdx = [];
    for (var i = 0; i < model.lines.length; i++) {
      if (/Failure message:|Loading errors encountered|Failed to load mod|Mod Loading has failed|could not be loaded/i.test(model.lines[i]) && failIdx.length < 4) failIdx.push(i);
    }
    if (excLine >= 0) failIdx.push(excLine);
    for (var f = 0; f < model.frames.length && f < 2; f++) failIdx.push(model.frames[f].line);

    var title = suspects.length
      ? (model.info.loaderLabel || 'Forge') + ' 모드 불러오기 실패 — ' + (suspects[0].name || suspects[0].id) + ' 모드에서 오류가 발생했습니다'
      : (model.info.loaderLabel || 'Forge') + ' 모드 불러오기 실패 (ModLoadingException)';
    var desc = (model.info.loaderLabel || 'Forge') + '가 모드를 초기화하다 `ModLoadingException`을 던졌습니다. 로그의 `Failure message`나 크래시 리포트의 `Loading errors encountered` 줄이 원인을 직접 알려 줍니다.' + (suspects.length ? ' 스택트레이스 기준으로는 **' + (suspects[0].name || suspects[0].id) + '** 모드가 가장 의심됩니다.' : '');

    var steps = [
      { title: '`Failure message` 줄 확인', body: '그 줄에 "Mod X requires mod Y", "Missing or unsupported mandatory dependencies" 같은 구체적인 이유가 적혀 있습니다. 아래 근거 로그에서 확인합니다.' },
      { title: suspects.length ? (suspects[0].name || suspects[0].id) + ' 모드 업데이트 또는 제거' : '최근에 추가·업데이트한 모드 제거', body: 'Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + (model.info.loaderLabel || 'Forge') + ' ' + (model.info.loaderVersion || '') + '에 맞는 버전인지 확인합니다.', link: suspects.length ? { label: 'Modrinth에서 ' + suspects[0].id + ' 찾기', url: LINK.modrinth(suspects[0].id) } : { label: 'Modrinth에서 ' + (model.info.loaderLabel || 'Forge') + ' 모드 찾기', url: LINK.modrinth((model.info.loaderLabel || 'Forge') + ' ' + (model.info.minecraft || '')) } },
      { title: '로더·게임 버전 맞추기', body: 'Forge 1.20.1은 47.x, NeoForge 1.21.1은 21.1.x처럼 게임 버전마다 로더 계열이 다릅니다. 모드가 요구하는 최소 로더 버전보다 낮으면 로더를 올립니다. ' + LT(model).loaderHint },
      { title: '의존 모드 설치', body: 'GeckoLib, Architectury API, CurseForge·Modrinth 라이브러리처럼 다른 모드가 요구하는 의존 모드를 빠짐없이 설치합니다.' },
      { title: '이분 탐색', body: 'mods 폴더의 절반을 빼고 실행하는 식으로 범인 모드를 좁힙니다. 최근에 바뀐 모드부터 의심합니다.' }
    ];
    return mk('forge-modloading', 88, 'Forge · NeoForge', title, desc, suspects.length ? 86 : 82, '보통', {
      suspects: suspects, evidence: evOf(model, failIdx, 6), steps: steps
    });
  }

  function ruleForge(model) {
    var out = [];
    var deps = model.forgeDeps || [];
    var hasModLoading = /ModLoadingException|Loading errors encountered|Mod Loading has failed|Loading has failed|Mod loading error has occurred|Failed to load mod/i.test(model.text);
    if (!deps.length) {
      if (hasModLoading) out.push(forgeGeneric(model));
      return out;
    }
    var first = deps[0];
    var isMissing = /^\s*\[?\s*MISSING\s*\]?\s*$/i.test(first.actual || '') || !first.actual;
    var reqMod = modById(model, first.requestedBy);
    var reqName = reqMod && reqMod.name ? reqMod.name : first.requestedBy;
    var title = isMissing
      ? (model.info.loaderLabel || 'Forge') + ' 필수 의존 모드가 빠졌습니다 — ' + first.modId + ' (' + reqName + '가 요구)'
      : (model.info.loaderLabel || 'Forge') + ' 의존 모드 버전이 맞지 않습니다 — ' + first.modId + ' ' + first.actual + ' (요구 ' + first.range + ')';
    var desc = (model.info.loaderLabel || 'Forge') + '가 모드를 불러오기 전에 의존성 검사를 했는데, **' + reqName + '** (' + first.requestedBy + ') 모드가 요구하는 **' + first.modId + '**' + (first.range ? ' ' + first.range : '') + '이(가) ' + (isMissing ? '없거나' : first.actual + ' 버전으로 있는데 기준에 맞지 않아') + ' 게임 시작을 막았습니다.';
    var missing = deps.map(function (d) {
      return { id: d.modId, name: null, range: d.range || null, requiredBy: d.requestedBy + (d.actual && !isMissing ? ' (설치됨: ' + d.actual + ')' : '') };
    });
    var suspects = [];
    deps.forEach(function (d) {
      var m = modById(model, d.requestedBy) || { id: d.requestedBy, name: null, version: null, fileName: null };
      if (!suspects.some(function (s) { return s.id === m.id; })) suspects.push(suspectFromMod(m, '요구한 모드'));
    });
    var steps = [];
    var uniqDeps = [];
    deps.forEach(function (d) { if (!uniqDeps.some(function (u) { return u.modId === d.modId; })) uniqDeps.push(d); });
    uniqDeps.slice(0, 4).forEach(function (d) {
      steps.push({
        title: d.modId + ' 설치' + (d.actual && !isMissing ? ' · 버전 맞추기' : ''),
        body: 'Modrinth(없으면 CurseForge)에서 `' + d.modId + '`를 검색해 Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + (model.info.loaderLabel || 'Forge') + '용 파일을 받습니다.' + (d.range ? ' 요구 버전 범위: `' + d.range + '`' + (d.actual && !isMissing ? ' (지금 설치된 버전: ' + d.actual + ')' : '') : ''),
        link: { label: 'Modrinth에서 ' + d.modId + ' 찾기', url: LINK.modrinth(d.modId) }
      });
    });
    steps.push({ title: 'mods 폴더에 그대로 넣기', body: LT(model).modsBody + ' CurseForge 전용 모드라면 CurseForge 앱에서 설치하면 의존 모드까지 함께 받아집니다.' });
    steps.push({ title: '여러 의존 모드가 있으면 모두 설치', body: '로그의 `Mod ID:` 항목이 여러 개면 그 모드들을 한꺼번에 설치해야 게임이 시작됩니다.' });
    steps.push({ title: '다시 실행', body: '런처를 완전히 종료했다가 다시 시작합니다. 같은 오류가 나오면 남은 의존 모드가 더 있다는 뜻입니다.' });

    var evIdx = deps.map(function (d) { return d.line; });
    var excLine = model.topException ? model.topException.line : -1;
    if (excLine >= 0) evIdx.unshift(excLine);

    out.push(mk('forge-dependency', 94, 'Forge · NeoForge', title, desc, 95, '쉬움', {
      suspects: suspects, missing: missing, evidence: evOf(model, evIdx, 6), steps: steps
    }));
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  5. 중복 모드
   * ------------------------------------------------------------------ */
  function ruleDuplicate(model) {
    var dups = model.duplicates || [];
    if (!dups.length) return null;
    var d0 = dups[0];
    var mod = modById(model, d0.id);
    var title = '같은 모드가 두 개 들어 있습니다 — ' + (mod && mod.name ? mod.name + ' (' + d0.id + ')' : d0.id);
    var desc = '모드 ID **' + d0.id + '**가 두 번 이상 등록되었습니다. 보통 모드를 업데이트하면서 새 jar를 넣고 옛 jar를 지우지 않았을 때 생깁니다. 같은 모드가 두 개면 클래스가 충돌해서 게임이 시작되지 않습니다.';
    var steps = [
      { title: 'mods 폴더에서 같은 모드 jar 찾기', body: '`' + d0.id + '` 또는 모드 이름이 들어간 `.jar`가 두 개 이상인지 확인합니다. 보통 `mod-1.0.jar`, `mod-1.1.jar`처럼 버전만 다른 파일이 함께 있습니다. ' + LT(model).modsFind },
      { title: '오래된 파일 삭제 · 최신 파일 다시 받기', body: '최신 버전 하나만 남기고 나머지를 휴지통으로 옮긴 뒤 실행합니다. 남긴 파일이 불확실하면 Modrinth에서 최신 버전을 다시 받습니다.', link: { label: 'Modrinth에서 ' + d0.id + ' 찾기', url: LINK.modrinth(d0.id) } },
      { title: '로더가 섞이지 않았는지 확인', body: 'Forge·NeoForge용 jar와 Fabric용 jar를 같은 mods 폴더에 넣으면 같은 모드가 중복될 수 있습니다. 인스턴스(프로필)마다 mods 폴더가 따로인지 확인합니다.' },
      { title: '다시 실행', body: '런처를 껐다 켜고 같은 오류가 사라졌는지 확인합니다.' }
    ];
    return mk('duplicate-mod', 93, '모드 구성', title, desc, 92, '쉬움', {
      suspects: [suspectFromMod(mod || { id: d0.id, name: null, version: null, fileName: null }, '중복 모드')],
      evidence: evOf(model, dups.map(function (d) { return d.line; }), 5),
      steps: steps
    });
  }

  /* ------------------------------------------------------------------ *
   *  6. Sodium / Iris + OptiFine 충돌
   * ------------------------------------------------------------------ */
  function ruleSodiumOptifine(model) {
    var text = model.text;
    var optiMods = [], renderMods = [];
    model.mods.forEach(function (m) {
      var id = m.id.toLowerCase();
      var all = (m.name || '') + ' ' + (m.fileName || '');
      if (id === 'optifine' || id === 'optifabric' || /optifine/i.test(all)) optiMods.push(m);
      else if (/^sodium/.test(id) || id === 'iris' || id === 'embeddium' || id === 'rubidium' || id === 'oculus' || /sodium|iris|embeddium|rubidium|oculus/i.test(m.name || '')) renderMods.push(m);
    });
    var textOpti = /optifine/i.test(text);
    var textRender = /sodium|embeddium|rubidium|\biris\b|oculus/i.test(text);
    var explicitConflict = /optifine[^\n]{0,80}(?:incompatible|conflict|breaks|crash)|(?:incompatible|conflict|breaks)[^\n]{0,80}optifine/i.test(text) || (textOpti && /net\.optifine\./i.test(text) && textRender);

    var hasBothMods = optiMods.length > 0 && renderMods.length > 0;
    if (!hasBothMods && !(explicitConflict && textOpti && textRender)) return null;

    var sodiumEntry = renderMods.filter(function (m) { return /^sodium|embeddium|rubidium|oculus/i.test(m.id); })[0] || renderMods[0];
    var irisEntry = renderMods.filter(function (m) { return m.id === 'iris'; })[0];
    optiMods.sort(function (a, b) { return (a.id === 'optifine' ? 0 : 1) - (b.id === 'optifine' ? 0 : 1); });

    var suspects = [];
    optiMods.forEach(function (m) { suspects.push(suspectFromMod(m, '충돌 모드')); });
    renderMods.forEach(function (m) { suspects.push(suspectFromMod(m, '충돌 모드')); });
    if (!suspects.length) {
      suspects.push({ id: 'optifine', name: 'OptiFine', version: null, fileName: null, role: '충돌 모드' });
      suspects.push({ id: 'sodium', name: 'Sodium', version: null, fileName: null, role: '충돌 모드' });
    }

    var hasOptiFabric = model.mods.some(function (m) { return m.id === 'optifabric' || /optifabric/i.test(m.name || ''); });
    var title = 'Sodium(Iris)과 OptiFine을 같이 쓰면 충돌합니다';
    var desc = '모드 목록에 **' + (sodiumEntry ? (sodiumEntry.name || sodiumEntry.id) : 'Sodium') + '**' + (irisEntry ? '·Iris' : '') + '와 **OptiFine**이 함께 있습니다. 둘 다 게임의 렌더링 엔진을 통째로 바꾸는 모드라서 같은 게임에 함께 넣으면 반드시 충돌합니다.' + (hasOptiFabric ? ' OptiFabric으로 OptiFine을 Fabric에 얹은 상태입니다.' : '');

    var steps = [
      { title: 'OptiFine 빼기', body: 'mods 폴더에서 OptiFine jar' + (hasOptiFabric ? '와 OptiFabric' : '') + '을 뺍니다. Fabric·NeoForge에서는 OptiFine 없이 Sodium + Iris 조합이 더 빠르고 쉐이더도 대부분 동작합니다. (리소스팩에 OptiFine 기능이 필요하면 옵션에서 OptiFine 리소스팩도 함께 뺍니다.)' },
      { title: 'Sodium + Iris 조합으로 교체', body: '쉐이더를 쓰려면 Iris를 설치합니다. Iris는 Sodium과 함께 동작하고, OptiFine용 쉐이더팩(SEUS, BSL, Complementary 등)도 대부분 Iris에서 열립니다. 버전이 맞지 않는 팩만 열리지 않는 경우가 있습니다.', link: { label: 'Iris (Modrinth)', url: LINK.iris } },
      { title: 'OptiFine 기능은 다른 모드로 대체', body: '줌 → Zoomify, 연결된 텍스처 → Continuity, 동적 조명 → LambDynamicLights, 망토 → Capes. Sodium Extra는 세부 그래픽 설정을 추가합니다.', link: { label: 'Sodium (Modrinth)', url: LINK.sodium } },
      { title: 'Forge·NeoForge라면', body: 'Sodium의 Forge 포트 대신 Embeddium을 쓰고, 쉐이더는 Oculus를 사용합니다. OptiFine은 빼는 것이 충돌이 훨씬 적습니다.', link: { label: 'Embeddium (Modrinth)', url: LINK.embeddium } },
      { title: '확인', body: 'OptiFine이 mods 폴더에 없는데도 렌더링 오류가 계속되면 새로 생긴 crash-report를 이 분석기에 다시 넣어 확인합니다.' }
    ];

    var evIdx = [];
    for (var i = 0; i < model.lines.length; i++) {
      var ln = model.lines[i];
      if (/optifine/i.test(ln) && (/\.jar/.test(ln) || /optifine:|Resource Packs:/i.test(ln) || /at net\.optifine/.test(ln) || /incompatible/i.test(ln))) evIdx.push(i);
      else if (/(sodium|iris|embeddium)[^\n]{0,60}(incompatible|conflict|breaks)|(?:incompatible|conflict|breaks)[^\n]{0,60}(sodium|iris|embeddium)/i.test(ln)) evIdx.push(i);
      if (evIdx.length >= 6) break;
    }
    if (!evIdx.length && model.topException) evIdx.push(model.topException.line);

    return mk('sodium-optifine-conflict', 92, '그래픽 · 렌더링', title, desc, hasBothMods ? 92 : 86, '보통', {
      suspects: suspects, evidence: evOf(model, evIdx, 6), steps: steps,
      notes: ['OptiFine은 2026년 기준 Fabric·NeoForge 최신 버전과 호환되지 않는 경우가 많습니다. Sodium·Iris·Embeddium이 표준 대안입니다.']
    });
  }

  /* ------------------------------------------------------------------ *
   *  7. Mixin 오류
   * ------------------------------------------------------------------ */
  function ruleMixin(model) {
    if (!model.mixin || !model.mixin.present) return null;
    var top = topSuspects(model, 2, '의심 모드');
    var suspects = top.list;
    // 'from mod X' 로 직접 지목된 모드가 있으면 우선
    (model.mixin.fromMods || []).forEach(function (id) {
      var m = modById(model, id) || { id: id, name: null, version: null, fileName: null };
      if (!suspects.some(function (s) { return s.id === id; })) suspects.unshift(suspectFromMod(m, '의심 모드'));
    });
    suspects = suspects.slice(0, 3);

    var topName = suspects.length ? (suspects[0].name || suspects[0].id) : null;
    var title = topName ? 'Mixin 적용 실패 — ' + topName + ' 모드가 게임 코드를 수정하다가 오류를 냈습니다' : 'Mixin 적용 실패 — 모드가 게임 코드를 수정하다가 오류를 냈습니다';
    var desc = '`MixinApplyError`·`InvalidMixinException` 계열 오류는 모드가 바닐라(또는 다른 모드) 클래스의 특정 메서드·필드를 찾아 끼워 넣으려다 실패했다는 뜻입니다. Minecraft 버전이 바뀌면서 대상 코드가 달라졌거나 두 모드가 같은 코드를 건드릴 때 주로 발생합니다.' +
      (topName ? ' 이 로그에서는 **' + topName + '** 모드가 가장 의심됩니다.' : ' 로그의 `from mod ...` 또는 mixin 설정 파일 이름이 범인 모드를 가리킵니다.');
    if ((model.mixin.fromMods || []).length) desc += ' (로그 표시: from mod ' + model.mixin.fromMods.join(', ') + ')';
    var cfg = model.mixin.configs && model.mixin.configs.length ? model.mixin.configs[0] + '.mixins.json' : null;

    var lt0 = model.info.loaderLabel || 'Fabric';
    var mixinLoaderStep = (model.info.loaderType === 'forge' || model.info.loaderType === 'neoforge')
      ? { title: 'Forge · NeoForge 로더 최신으로', body: 'Forge/NeoForge 로더가 오래되면 최신 모드의 Mixin 대상과 어긋납니다. 인스턴스의 로더 버전을 모드가 요구하는 버전 이상으로 올립니다. ' + LT(model).loaderHint }
      : lt0 === 'Quilt'
        ? { title: 'Quilt Loader · Quilted Fabric API 최신으로', body: '로더와 Quilted Fabric API가 오래되면 최신 모드의 Mixin 대상과 어긋납니다. ' + LT(model).loaderHint }
        : { title: 'Fabric Loader · Fabric API 최신으로', body: '로더와 Fabric API가 오래되면 최신 모드의 Mixin 대상과 어긋납니다. ' + LT(model).loaderHint };
    var steps = [
      { title: topName ? topName + ' 최신 버전으로 업데이트' : '최근에 추가·업데이트한 모드 업데이트', body: 'Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + lt0 + ' ' + (model.info.loaderVersion || '') + '에 맞는 최신 jar를 받습니다. 이미 최신이라면 그 모드를 빼고 실행합니다.', link: topName ? { label: 'Modrinth에서 ' + suspects[0].id + ' 찾기', url: LINK.modrinth(suspects[0].id) } : null },
      { title: '최근에 추가·업데이트한 모드 확인', body: '크래시 직전에 바뀐 모드가 가장 유력합니다. 같은 기능(최적화·HUD·애니메이션·렌더링)을 하는 모드가 둘이면 하나만 남깁니다.' },
      mixinLoaderStep,
      { title: '이분 탐색으로 범인 좁히기', body: 'mods 폴더의 절반을 빼고 실행해서 "실행되면 뺀 쪽에 범인, 안 되면 남긴 쪽에 범인"인 식으로 좁힙니다. 모드 20개면 5번 안에 찾습니다. ' + LT(model).modsFind },
      { title: '로그 단서 확인', body: (cfg ? 'mixin 설정 이름 `' + cfg + '`' : '`from mod ...` 줄') + '과 스택트레이스의 모드 패키지 이름이 범인 모드를 가리킵니다. 아래 근거 로그를 확인합니다.' }
    ];

    var evIdx = (model.mixin.lines || []).map(function (l) { return l.line; });
    if (model.topException) evIdx.push(model.topException.line);
    for (var f = 0; f < model.frames.length; f++) {
      if (!VANILLA_CLS.test(model.frames[f].cls + '.') && evIdx.length < 8) evIdx.push(model.frames[f].line);
    }

    return mk('mixin-error', 90, 'Mixin · 코드 주입', title, desc, topName ? 92 : 78, '보통', {
      suspects: suspects, evidence: evOf(model, evIdx, 8), steps: steps
    });
  }

  /* ------------------------------------------------------------------ *
   *  8. Ticking entity / block entity
   * ------------------------------------------------------------------ */
  function ruleTicking(model) {
    var t = model.ticking;
    if (!t) return null;
    var coords = t.block || (t.exact ? { x: Math.floor(t.exact.x), y: Math.floor(t.exact.y), z: Math.floor(t.exact.z) } : null);
    var coordStr = coords ? '(' + coords.x + ', ' + coords.y + ', ' + coords.z + ')' : '';
    var targetName = t.kind === 'block' ? (t.blockName || '블록 엔티티') : (t.entityType || t.entityName || '개체');
    var top = topSuspects(model, 2, '의심 모드');
    var suspects = top.list;
    if (t.namespace) {
      var nm = modById(model, t.namespace) || { id: t.namespace, name: null, version: null, fileName: null };
      suspects = suspects.filter(function (s) { return s.id !== t.namespace; });
      suspects.unshift(suspectFromMod(nm, '의심 모드'));
    }
    suspects = suspects.slice(0, 3);

    var kindLabel = t.kind === 'block' ? '블록 개체(블록 엔티티)' : t.kind === 'player' ? '플레이어' : '월드 개체(엔티티)';
    var title = kindLabel + '가 오류를 냅니다 — ' + targetName + (coordStr ? ' @ ' + coordStr : '');
    var desc = '게임이 월드를 처리하다가 **' + targetName + '** ' + (t.kind === 'block' ? '블록 엔티티' : '개체') + '를 처리하던 중 예외로 멈췄습니다.' +
      (coordStr ? ' 위치는 **' + coordStr + '** 부근입니다.' : '') +
      (suspects.length ? ' 스택트레이스 기준으로는 **' + (suspects[0].name || suspects[0].id) + '** 모드가 의심됩니다.' : '') +
      ' 이 개체를 제거하거나, 이 개체를 건드린 모드를 고치면 해결됩니다.';

    var tx, ty, tz, tpCode = null, killCode = null;
    if (t.exact) { tx = t.exact.x; ty = Math.floor(t.exact.y) + 1; tz = t.exact.z; }
    else if (coords) { tx = coords.x + 0.5; ty = coords.y + 1; tz = coords.z + 0.5; }
    if (coords) {
      tpCode = '/tp @s ' + tx + ' ' + ty + ' ' + tz;
      if (t.kind === 'entity' && t.entityType) killCode = '/kill @e[type=' + t.entityType + ',x=' + coords.x + ',y=' + coords.y + ',z=' + coords.z + ',distance=..16]';
      else if (t.kind === 'entity') killCode = '/kill @e[x=' + coords.x + ',y=' + coords.y + ',z=' + coords.z + ',distance=..8,type=!player]';
    }

    var steps = [
      { title: '월드 백업 먼저', body: LT(model).saves },
      { title: coordStr ? '좌표로 이동해 개체 확인' : '문제 개체 찾기', body: coordStr ? '크리에이티브 모드에서 아래 명령으로 이동한 뒤 주변을 살펴봅니다.' + (t.kind === 'block' ? ' 블록 엔티티라면 그 위치의 블록을 보고 부수면 됩니다.' : ' 보이는 개체가 문제의 개체입니다.') : '크래시 리포트의 `-- Entity being ticked --` 항목에 좌표(`Exact location`, `Block location`)가 적혀 있습니다.', code: tpCode },
      { title: t.kind === 'block' ? '문제 블록 부수기' : '개체 제거', body: t.kind === 'block' ? '좌표의 블록을 부수고(또는 `/setblock ' + (coords ? coords.x + ' ' + coords.y + ' ' + coords.z : 'x y z') + ' air destroy`), 게임을 저장했다가 다시 들어옵니다.' : '아래 명령으로 그 주변의 문제 개체를 지웁니다. 월드에 따라 개체가 다시 생성될 수 있으니 다시 생기면 원인 모드를 고쳐야 합니다.' + (t.entityType ? ' 대상: `' + t.entityType + '`' : ''), code: killCode },
      { title: '원인 모드 고치기', body: suspects.length ? '**' + (suspects[0].name || suspects[0].id) + '** (' + suspects[0].id + ') 모드의 개체·블록이 예외를 던지고 있습니다. 모드를 Minecraft ' + (model.info.minecraft || '현재 버전') + '용 최신 버전으로 업데이트하고, 계속되면 빼 봅니다.' : '개체를 추가한 모드(커스텀 아이템·기계·몹 모드 등)를 업데이트하거나 빼 봅니다.', link: suspects.length ? { label: 'Modrinth에서 ' + suspects[0].id + ' 찾기', url: LINK.modrinth(suspects[0].id) } : null },
      { title: '예외 내용 확인', body: model.topException ? '예외는 `' + model.topException.cls + (model.topException.message ? ': ' + model.topException.message.slice(0, 140) : '') + '`입니다. 아래 근거 로그에서 첫 스택 줄을 보면 어떤 모드 메서드에서 오류가 났는지 알 수 있습니다.' : '같은 로그의 예외 줄을 아래 근거 로그에서 확인합니다.' }
    ];

    var evIdx = (t.lines || []).slice(0, 12);
    if (model.topException) evIdx.unshift(model.topException.line);
    if (t.classPath) { var cl = findLine(model, new RegExp(t.classPath.split('.').pop().replace(/[$]/g, '\\$'))); if (cl >= 0) evIdx.push(cl); }
    for (var f = 0; f < model.frames.length; f++) {
      if (!VANILLA_CLS.test(model.frames[f].cls + '.')) { evIdx.push(model.frames[f].line); break; }
    }

    return mk('ticking-entity', 82, '월드 · 엔티티', title, desc, 88, '보통', {
      suspects: suspects, evidence: evOf(model, evIdx, 12), steps: steps,
      notes: t.exact ? ['정확한 좌표: ' + t.exact.x + ', ' + t.exact.y + ', ' + t.exact.z] : []
    });
  }

  /* ------------------------------------------------------------------ *
   *  9. 월드 / 청크 / NBT 손상
   * ------------------------------------------------------------------ */
  function ruleWorldCorruption(model) {
    var text = model.text;
    var strong = /Corrupted NBT|Chunk format error|Failed to read (?:chunk|NBT)|Region file .{0,90}corrupt|Compressed stream ended prematurely|ChunkSerializer|net\.minecraft\.nbt\.NbtIo|RegionFile(?:Storage)?\b/i.test(text);
    var soft = /(?:corrupt(?:ed)?|damaged|invalid|incomplete)\s+(?:chunk|region|world|save|nbt|data)|(?:chunk|region|nbt).{0,30}(?:corrupt|EOF|truncat|prematurely|failed to read)|EOFException.{0,120}(?:\.mca|chunk|region|nbt)/i.test(text);
    var exc = model.exceptions[0];
    var ioExc = model.exceptions.some(function (e) { return /IOException|EOFException|ZipException|DataFormatException|RuntimeException|IllegalStateException|ArrayIndexOutOfBoundsException/.test(e.cls); });
    if (!(strong || (soft && ioExc))) return null;
    if (model.ticking && model.ticking.kind === 'entity' && !/ChunkSerializer|NbtIo|RegionFile|\.mca|Corrupted NBT/i.test(text)) return null;

    var ch = model.chunks;
    var region = null;
    if (ch) {
      var bx = ch.blockX != null ? ch.blockX : (ch.chunkX != null ? ch.chunkX * 16 : null);
      var bz = ch.blockZ != null ? ch.blockZ : (ch.chunkZ != null ? ch.chunkZ * 16 : null);
      if (bx != null && bz != null) region = { rx: Math.floor(bx / 512), rz: Math.floor(bz / 512) };
    }
    var title = '월드 저장 데이터(청크·NBT)가 손상되었습니다';
    var desc = '로그에 청크·리전 파일·NBT를 읽다가 실패한 예외가 있습니다. 게임 도중 PC가 꺼지거나 강제 종료되었거나, 월드 저장 중 문제가 생기면 이런 오류가 납니다. 세이브 데이터 자체가 깨진 경우가 많아 백업으로 되돌리는 것이 가장 확실합니다.';

    var steps = [
      { title: '게임을 끄고 월드 폴더 백업', body: LT(model).saves },
      { title: '자동 백업으로 되돌리기', body: LT(model).savesBackups },
      { title: 'region 파일 확인', body: (region ? '문제 좌표가 약 (' + (ch.blockX != null ? ch.blockX : ch.chunkX * 16) + ', ' + (ch.blockZ != null ? ch.blockZ : ch.chunkZ * 16) + ') 부근이니 `r.' + region.rx + '.' + region.rz + '.mca` 파일을 의심해 봅니다. ' : '') + '한 청크만 깨졌다면 해당 region 파일(`r.X.Z.mca`, 좌표 ÷ 512)을 다른 곳으로 옮기고 게임을 켜면 그 지역이 새로 생성됩니다. 그 지역의 블록·엔티티는 사라지니 백업 후에 진행합니다.' },
      { title: '디스크·강제 종료 확인', body: '게임 도중 전원이 꺼지거나 저장 중 강제 종료하면 NBT가 깨지기 쉽습니다. SSD 상태를 확인하고, 저장 아이콘이 사라진 뒤 게임을 종료합니다.' },
      { title: '모드가 원인이면', body: '월드 생성·블록 엔티티·커스텀 데이터를 다루는 모드가 잘못된 NBT를 쓸 수 있습니다. 새 월드에서 그 모드만으로 테스트합니다.' }
    ];

    var evIdx = [];
    for (var i = 0; i < model.lines.length; i++) {
      if (/corrupt|EOFException|NbtIo|ChunkSerializer|RegionFile|\.mca|Compressed stream|Failed to read|NBT/i.test(model.lines[i])) evIdx.push(i);
      if (evIdx.length >= 6) break;
    }
    if (model.topException) evIdx.unshift(model.topException.line);

    return mk('world-corruption', 86, '월드 · 데이터', title, desc, 85, '어려움', {
      evidence: evOf(model, evIdx, 7), steps: steps
    });
  }

  /* ------------------------------------------------------------------ *
   *  10. OpenGL / GLFW
   * ------------------------------------------------------------------ */
  function ruleGlfw(model) {
    var text = model.text;
    var m = text.match(/GLFW error (\d+)[:\s]*([^\n]*)/i);
    var pixel = /Pixel format not accelerated/i.test(text);
    if (!m && !pixel) return null;
    var code = m ? parseInt(m[1], 10) : null;
    var msg = m ? m[2].trim() : 'Pixel format not accelerated';
    var title, desc;
    if (code === 65542 || /does not appear to support OpenGL/i.test(msg)) {
      title = '그래픽 드라이버가 OpenGL을 지원하지 않는다고 보고합니다 (GLFW 65542)';
      desc = '`GLFW error 65542`는 그래픽 드라이버가 OpenGL 자체를 제공하지 않는다고 답한 상태입니다. 드라이버가 설치되지 않았거나, 내장 그래픽·원격 접속·가상머신으로 실행되었거나, 드라이버가 너무 오래되었을 때 발생합니다.';
    } else if (code === 65543 || /Failed to create OpenGL context/i.test(msg)) {
      title = 'OpenGL 컨텍스트를 만들지 못했습니다 (GLFW 65543)';
      desc = '`GLFW error 65543`은 그래픽 드라이버가 게임이 요구하는 OpenGL 버전을 만들지 못했다는 뜻입니다. 오래된 그래픽 드라이버, 노트북 내장 그래픽 실행, 원격 데스크톱이 흔한 원인입니다.';
    } else if (pixel) {
      title = '픽셀 포맷을 가속하지 못했습니다 (Pixel format not accelerated)';
      desc = '그래픽 드라이버가 OpenGL 가속을 하지 못한다고 보고했습니다. 오래된 Intel 내장 그래픽 드라이버나 원격 접속 환경에서 자주 발생합니다.';
    } else {
      title = 'OpenGL 초기화 실패 (GLFW' + (code ? ' ' + code : '') + ')';
      desc = '게임 창을 만들기 전에 그래픽 드라이버가 OpenGL 오류를 냈습니다.' + (msg ? ' 드라이버 메시지: `' + msg + '`' : '');
    }
    var steps = [
      { title: '그래픽 드라이버 재설치', body: 'Windows Update 드라이버가 아니라 NVIDIA·AMD·Intel 공식 사이트에서 최신(또는 안정) 버전을 받아 설치합니다. 설치 후 PC를 재부팅합니다.', link: { label: 'NVIDIA 드라이버', url: LINK.nvidia } },
      { title: '노트북은 고성능 GPU로 실행되게 설정', body: 'Windows 설정 → 시스템 → 화면 → 그래픽에서 `javaw.exe`(런처가 쓰는 Java)를 추가하고 "고성능"으로 지정합니다. NVIDIA 제어판 → 3D 설정 관리 → Java에 "고성능 NVIDIA 프로세서"를 고르는 방법도 있습니다.' },
      { title: '원격 데스크톱·가상머신에서 실행하지 않기', body: '원격 접속(RDP)·가상머신은 OpenGL 가속이 되지 않습니다. 실제 모니터가 연결된 PC에서 실행합니다.' },
      { title: '오래된 PC·그래픽 카드라면', body: 'Minecraft 1.17 이상은 OpenGL 3.2가 필요합니다. 그래픽 카드가 지원하지 않으면 1.16.5 이하 버전을 쓰거나, 가능하면 GPU가 있는 PC를 사용합니다.' },
      { title: '그래도 안 되면', body: '디스코드·GeForce Experience·OBS 등의 화면 오버레이를 끄고, Windows의 "호환성 모드" 설정을 해제합니다.' }
    ];
    var evIdx = [];
    for (var i = 0; i < model.lines.length; i++) {
      if (/GLFW error|Pixel format|OpenGL|GLX|WGL/i.test(model.lines[i])) evIdx.push(i);
      if (evIdx.length >= 4) break;
    }
    return mk('glfw-opengl', 88, '그래픽 · 렌더링', title, desc, 92, '보통', {
      evidence: evOf(model, evIdx, 5), steps: steps,
      notes: code ? ['드라이버 메시지: ' + msg] : []
    });
  }

  /* ------------------------------------------------------------------ *
   *  11. 쉐이더 컴파일 · GPU 메모리
   * ------------------------------------------------------------------ */
  function ruleShader(model) {
    var text = model.text;
    if (/OutOfVideoMemory|Out of video memory/i.test(text)) {
      var evIdx = [];
      for (var i = 0; i < model.lines.length; i++) if (/OutOfVideoMemory|Out of video memory|VRAM|GL_OUT_OF_MEMORY/i.test(model.lines[i])) evIdx.push(i);
      return mk('gpu-memory', 86, '그래픽 · 렌더링', 'GPU(비디오) 메모리가 부족합니다', '`OutOfVideoMemory`는 그래픽 카드의 VRAM이 부족하다는 뜻입니다. 고해상도 리소스팩·쉐이더·높은 렌더 거리·큰 화면 해상도가 겹치면 자주 발생합니다.', 86, '쉬움', {
        evidence: evOf(model, evIdx.length ? evIdx : [model.topException ? model.topException.line : 0], 4),
        steps: [
          { title: '렌더 거리·해상도 낮추기', body: 'Options → Video Settings에서 렌더 거리를 12청크 이하로, 전체 화면 해상도를 낮춥니다.' },
          { title: '쉐이더·고해상도 리소스팩 끄기', body: 'Iris·OptiFine 쉐이더의 그림자 해상도·볼류메트릭 옵션을 낮추거나, 256x 이상 리소스팩을 뺍니다.' },
          { title: 'VRAM을 많이 쓰는 다른 프로그램 종료', body: '게임을 끄고 브라우저 GPU 가속·영상 편집·다른 게임을 닫은 뒤 다시 실행합니다.' },
          { title: '그래픽 드라이버 최신으로', body: '드라이버 업데이트로 VRAM 관리가 나아지는 경우가 있습니다.' }
        ]
      });
    }
    var re = /Shader compilation failed|shader(?:pack)? .{0,50}(?:failed to compile|compile (?:error|failed)|failed)|Failed to compile (?:shader|program|shaderpack)|GLSL (?:compile|link) (?:error|failed)|Framebuffer is incomplete|GL_INVALID_FRAMEBUFFER_OPERATION|Unable to compile shader/i;
    var evIdx2 = [];
    for (var j = 0; j < model.lines.length; j++) {
      // "Shaders are disabled because no valid shaderpack is selected" 같은 정상 안내 줄은 쉐이더 오류가 아니다.
      if (re.test(model.lines[j]) || (/shaderpack/i.test(model.lines[j]) && /fail|error|invalid|compile|unable|exception|could not|corrupt/i.test(model.lines[j]))) evIdx2.push(j);
    }
    if (!evIdx2.length && !re.test(text)) return null;
    return mk('shader-compile', 85, '그래픽 · 렌더링', '쉐이더 팩이 이 그래픽 카드·드라이버에서 컴파일되지 않았습니다', '쉐이더 팩의 GLSL 코드를 그래픽 드라이버가 컴파일하지 못했습니다. 쉐이더 팩 버전이 게임·Iris·OptiFine 버전과 맞지 않거나, 드라이버가 오래되었거나, GPU가 그 쉐이더 기능을 지원하지 않을 때 발생합니다.', 86, '쉬움', {
      evidence: evOf(model, evIdx2.length ? evIdx2 : [model.topException ? model.topException.line : 0], 5),
      steps: [
        { title: '쉐이더 끄고 실행', body: 'Options → Video Settings → Shader Packs → Off로 바꾸고 실행되는지 확인합니다.' },
        { title: '문제 쉐이더 팩 업데이트 또는 교체', body: '쉐이더 팩이 Minecraft ' + (model.info.minecraft || '현재 버전') + '와 Iris·OptiFine 버전에 맞는지 확인하고 최신 버전으로 받습니다. 다른 쉐이더 팩(Complementary, BSL 등)으로 바꿔 테스트합니다.' },
        { title: '그래픽 드라이버 최신으로', body: 'NVIDIA·AMD·Intel 공식 사이트에서 최신 드라이버를 설치합니다.' },
        { title: '고사양 옵션 낮추기', body: '그림자 해상도·볼류메트릭 라이트·SSAO 옵션을 낮추거나 끕니다.' },
        { title: 'Iris·Sodium 최신으로', body: '쉐이더 로더(Iris 또는 Oculus)와 Sodium·Embeddium을 게임 버전에 맞는 최신으로 업데이트합니다.', link: { label: 'Iris (Modrinth)', url: LINK.iris } }
      ]
    });
  }

  /* ------------------------------------------------------------------ *
   *  12. 네이티브 크래시 (hs_err / EXCEPTION_ACCESS_VIOLATION)
   * ------------------------------------------------------------------ */
  function ruleNativeCrash(model) {
    var text = model.text;
    if (!/A fatal error has been detected by the Java Runtime Environment|EXCEPTION_ACCESS_VIOLATION|SIGSEGV|Problematic frame:|hs_err_pid/i.test(text)) return null;
    var frameM = text.match(/Problematic frame:\s*\n\s*#?\s*([A-Z])\s+\[([^\]]+\s]+)/) || text.match(/\[([A-Za-z0-9_.\-]+\.(?:dll|so))\+[0-9a-fx]+\]/i);
    var mod = frameM ? frameM[frameM.length - 1] : null;
    var isGpu = mod && /nvoglv|nvwgf|atio|aticfx|amdvlk|amdvlk64|radeonsi|libGL|libEGL|opengl32|ig[0-9a-z]*icd|igdumdim|igd10iumd|vulkan/i.test(mod);
    var isJvm = mod && /^(?:jvm|java|libjvm)/i.test(mod);
    var code = /EXCEPTION_ACCESS_VIOLATION/.test(text) ? 'EXCEPTION_ACCESS_VIOLATION' : /SIGSEGV/.test(text) ? 'SIGSEGV' : null;
    var title = isGpu
      ? '그래픽 드라이버에서 네이티브 크래시가 발생했습니다' + (mod ? ' (' + mod + ')' : '')
      : isJvm
        ? 'Java(JVM) 내부에서 네이티브 크래시가 발생했습니다' + (code ? ' (' + code + ')' : '')
        : 'JVM 네이티브 크래시 (hs_err)' + (code ? ' · ' + code : '');
    var desc = 'Java 예외가 아니라 게임 프로세스가 운영체제 수준에서 종료되었습니다' + (code ? ' (`' + code + '`)' : '') + '. ' +
      (isGpu ? '원인 위치가 그래픽 드라이버 모듈(' + mod + ')이라 드라이버·오버레이·GPU 오버클럭이 흔한 원인입니다.'
        : isJvm ? 'jvm.dll에서 종료되었다면 Java 설치 손상, 메모리 불량, 백신·오버레이 간섭을 의심합니다.' : '드라이버·메모리·오버클럭·오버레이가 흔한 원인입니다.');
    var steps = [
      { title: '그래픽 드라이버 클린 재설치', body: '제조사 공식 드라이버로 클린 설치합니다(DDU·AMD Cleanup Utils로 기존 드라이버를 지운 뒤 재설치). 노트북은 내장·외장 GPU 드라이버를 모두 최신으로 맞춥니다.', link: { label: 'NVIDIA 드라이버', url: LINK.nvidia } },
      { title: '화면 오버레이 끄기', body: '디스코드 오버레이, GeForce Experience·게임 필터, MSI Afterburner·RivaTuner, OBS 게임 캡처, 바이러스 백신 게임 부스트 기능을 끄고 테스트합니다.' },
      { title: '오버클럭·XMP 잠시 끄기', body: '메모리 XMP·EXPO, CPU·GPU 오버클럭을 기본값으로 되돌리고 안정적으로 동작하는지 확인합니다.' },
      { title: 'Java·런처 정리', body: '공식 런처의 기본 Java로 실행해 보고, 직접 설치한 Java를 쓴다면 64비트 최신으로 재설치합니다.' },
      { title: '그래도 반복되면', body: '게임 폴더에 생긴 `hs_err_pid*.log` 파일을 열어 `Problematic frame`과 메모리 정보를 확인하고, 하드웨어 점검(메모리 테스트·온도)을 진행합니다.' }
    ];
    var evIdx = [];
    for (var i = 0; i < model.lines.length; i++) {
      if (/fatal error|EXCEPTION_ACCESS_VIOLATION|Problematic frame|^#\s+[A-Z]\s+\[|SIGSEGV|hs_err/i.test(model.lines[i])) evIdx.push(i);
      if (evIdx.length >= 6) break;
    }
    return mk('native-crash', 86, '네이티브 크래시', title, desc, 88, '어려움', {
      evidence: evOf(model, evIdx, 6), steps: steps,
      notes: mod ? ['problematic frame: ' + mod] : []
    });
  }

  /* ------------------------------------------------------------------ *
   *  13. 종료 코드
   * ------------------------------------------------------------------ */
  function exitCodeFinding(model) {
    var code = model.info.exitCode;
    if (code === null || code === undefined) return null;
    if (code === 0) return null;
    var hint = model.info.launcherHint;
    var hintText = hint ? ' 런처 표시: "The game crashed whilst ' + hint + '".' : '';
    var undef = (code >>> 0);

    if (code === -805306369) {
      return mk('exit-code-memory', 85, '종료 코드', '메모리 부족·응답 없음으로 강제 종료되었습니다 (종료 코드 -805306369)', '`-805306369`(0xCFFFFFFF)는 Windows가 "응답 없는 앱"으로 판단해 강제로 닫았거나, JVM이 메모리 압박으로 가비지 컬렉션만 반복하다 멈췄을 때 나옵니다. 대형 모드팩에서 RAM 부족이 가장 흔한 원인입니다. crash-report가 없어도 `logs/latest.log` 마지막 줄에 `OutOfMemoryError`가 있는지 확인하면 알 수 있습니다.' + hintText, 90, '쉬움', {
        evidence: evOf(model, [model.info.exitCodeLine, model.hints.crashedWhilstLine, model.hints.errorLine], 3),
        steps: [
          { title: 'RAM 할당 조정', body: LT(model).ramWhere + ' RAM을 6~8G로 늘리되 PC 전체 RAM의 절반은 넘기지 않습니다(16GB면 8G, 8GB면 4~5G). 대형 모드팩 로딩 중 "응답 없음"이 떠도 바로 닫지 말고 1~2분 기다립니다.', code: '-Xmx6G' },
          { title: '64비트 Java 확인', body: '`java -version` 결과에 `64-Bit Server VM`이 보여야 합니다.', code: 'java -version' },
          { title: '백그라운드·쉐이더 줄이기', body: '브라우저·디스코드·녹화 프로그램을 닫고, 쉐이더와 고해상도 리소스팩을 잠시 끕니다.' },
          { title: 'latest.log 확인', body: LT(model).latestLog + ' 마지막 줄에 `OutOfMemoryError`나 멈춘 위치가 기록되어 있으면 그 파일 전체를 이 분석기에 붙여넣어 확인합니다.' }
        ]
      });
    }
    if (code === -1073741819 || undef === 3221225477) {
      return mk('exit-code-native', 84, '종료 코드', '네이티브 액세스 위반으로 게임이 종료되었습니다 (종료 코드 -1073741819)', '`-1073741819`는 `0xC0000005`(액세스 위반)입니다. 그래픽 드라이버·화면 오버레이·모드의 네이티브 코드가 잘못된 메모리를 건드리면 발생합니다.' + hintText, 86, '보통', {
        evidence: evOf(model, [model.info.exitCodeLine], 2),
        steps: [
          { title: '그래픽 드라이버 재설치', body: '제조사 공식 드라이버로 클린 설치합니다.' },
          { title: '오버레이 끄기', body: '디스코드·GeForce Experience·Afterburner·OBS 게임 캡처 오버레이를 끕니다.' },
          { title: '최근에 추가한 모드 빼기', body: '모드를 하나씩 빼서 특정 모드가 원인인지 확인합니다.' },
          { title: 'Java 64비트 재설치', body: '공식 런처 기본 Java로 실행해 봅니다.' }
        ]
      });
    }
    if (code === -1073740791 || undef === 3221226505) {
      return mk('exit-code-native', 84, '종료 코드', '네이티브 크래시로 게임이 종료되었습니다 (종료 코드 -1073740791)', '`-1073740791`는 `0xC0000409`(스택 버퍼 오버런 감지)입니다. 그래픽 드라이버·백신·화면 오버레이 같은 네이티브 DLL이 원인일 때 많습니다.' + hintText, 84, '보통', {
        evidence: evOf(model, [model.info.exitCodeLine], 2),
        steps: [
          { title: '오버레이·후킹 프로그램 끄기', body: '디스코드, GeForce Experience, OBS, RGB 제어 프로그램, 백신 게임 부스트를 끄고 실행합니다.' },
          { title: '그래픽 드라이버 재설치', body: '제조사 공식 드라이버로 클린 설치합니다.' },
          { title: '최근에 추가한 모드·프로그램 빼기', body: '게임 직전에 설치한 모드나 프로그램을 되돌립니다.' }
        ]
      });
    }
    if (code === 1) {
      return mk('exit-code', 60, '종료 코드', '게임이 종료 코드 1로 비정상 종료되었습니다', '종료 코드 1은 "게임이 예외로 종료되었다"는 신호일 뿐 원인 자체는 아닙니다. 진짜 원인은 `crash-reports/` 폴더의 최신 `crash-*.txt`나 `logs/latest.log` 마지막 `ERROR` 줄에 있습니다.' + hintText, 80, '보통', {
        evidence: evOf(model, [model.info.exitCodeLine, model.hints.crashedWhilstLine, model.hints.errorLine], 4),
        steps: [
          { title: '`logs/latest.log` 마지막 50줄 확인', body: LT(model).latestLog + ' 마지막 `ERROR` 줄을 확인합니다.' },
          { title: '`crash-reports`의 최신 파일을 이 분석기에 붙여넣기', body: LT(model).crashReports + ' 내용 전체를 복사해 붙여넣으면 원인 모드를 바로 찾습니다.' },
          { title: '최근에 바꾼 것 되돌리기', body: '최근에 추가·업데이트한 모드, 리소스팩, 쉐이더를 끄고 실행합니다.' },
          { title: '런처 파일 검사', body: 'Modrinth App·Prism Launcher·CurseForge에서는 인스턴스 파일 무결성 검사(Verify·Repair)를 실행합니다. 공식 런처는 설치 → ⋯ → 편집에서 JVM 인수에 잘못된 값이 없는지 확인합니다.' },
          { title: 'Java 버전 확인', body: '1.20.5~1.21.11은 Java 21, 26.1 이상은 Java 25가 필요합니다. 64비트인지도 확인합니다.', code: 'java -version' }
        ]
      });
    }
    if (code === 255 || code === -1) {
      return mk('exit-code', 60, '종료 코드', '게임이 종료 코드 ' + code + '으로 끝났습니다', '종료 코드 ' + code + '은 런처나 JVM이 게임을 비정상 종료했을 때 흔히 나옵니다. 크래시 리포트가 없다면 `hs_err_pid*.log`(JVM 치명 오류)나 `logs/latest.log` 마지막 줄이 단서입니다.' + hintText, 76, '보통', {
        evidence: evOf(model, [model.info.exitCodeLine, model.hints.crashedWhilstLine, model.hints.errorLine], 4),
        steps: [
          { title: '`hs_err_pid*.log` 파일 찾기', body: '게임 폴더(또는 실행한 폴더)에 `hs_err_pid`로 시작하는 파일이 있으면 열어 `Problematic frame`을 확인합니다. 이 파일이 있으면 그래픽 드라이버·네이티브 크래시입니다.' },
          { title: '`logs/latest.log` 마지막 줄 확인', body: LT(model).latestLog + ' 게임이 어디까지 로딩되다 멈췄는지 확인합니다.' },
          { title: '백신·오버레이 확인', body: '백신이 `javaw.exe`를 차단하거나 게임 부스트·오버레이가 JVM을 종료하는 경우가 있습니다. 잠시 끄고 테스트합니다.' },
          { title: 'Java·런처 재설치', body: '공식 런처 기본 Java로 실행해 보고, 안 되면 런처를 재설치합니다.' },
          { title: 'crash-report가 있으면 붙여넣기', body: LT(model).crashReports }
        ]
      });
    }
    return mk('exit-code', 60, '종료 코드', '게임이 종료 코드 ' + code + '으로 끝났습니다', '게임 프로세스가 비정상 종료 코드 `' + code + '`로 끝났습니다. 런처·JVM·네이티브 크래시가 섞여 있을 수 있어 `logs/latest.log`와 crash-report를 함께 확인하는 것이 좋습니다.' + hintText, 64, '보통', {
      evidence: evOf(model, [model.info.exitCodeLine], 2),
      steps: [
        { title: '`logs/latest.log` 마지막 줄 확인', body: LT(model).latestLog + ' 게임이 어디까지 로딩되다 멈췄는지 확인합니다.' },
        { title: 'crash-report 붙여넣기', body: LT(model).crashReports },
        { title: 'Java 64비트·최신 런처 확인', body: '게임 버전에 맞는 Java(21 또는 25)와 최신 런처를 사용합니다.' }
      ]
    });
  }

  /* ------------------------------------------------------------------ *
   *  14. 잘못된 모드 파일
   * ------------------------------------------------------------------ */
  function ruleInvalidModFile(model) {
    if (!/is not a valid mod file|not a mod file|invalid mod file|failed to (?:load|read) mod file|unsupported mod file|mod file .{0,80}(?:corrupt|invalid)|Invalid or corrupted mod file/i.test(model.text)) return null;
    var evIdx = [];
    for (var i = 0; i < model.lines.length; i++) if (/mod file|valid mod|invalid|corrupt/i.test(model.lines[i])) evIdx.push(i);
    return mk('invalid-mod-file', 80, '모드 구성', '로더에 맞지 않거나 손상된 모드 파일이 있습니다', 'mods 폴더에 이 로더(Fabric·Forge·NeoForge)나 게임 버전이 맞지 않는 `.jar`, 또는 다운로드가 덜 되어 손상된 파일이 있습니다. 로더가 그 파일을 읽지 못해 게임 시작을 막았습니다.', 84, '쉬움', {
      evidence: evOf(model, evIdx.length ? evIdx : [0], 5),
      steps: [
        { title: '파일 이름과 로더 확인', body: '모드 페이지에서 내 로더(Fabric·NeoForge·Forge)용 파일인지 확인합니다. Fabric 모드를 Forge에 넣으면 이 오류가 납니다.' },
        { title: '게임 버전 확인', body: 'jar 파일 이름에 적힌 게임 버전(`1.20.1`, `+mc1.21.4` 등)이 인스턴스와 같은지 확인합니다.' },
        { title: '다시 다운로드', body: '파일 크기가 0KB이거나 너무 작으면 다운로드가 끊긴 것입니다. 지우고 다시 받습니다.' },
        { title: '문제 파일 빼고 실행', body: '방금 추가한 jar부터 하나씩 빼서 어떤 파일이 원인인지 찾습니다.' }
      ]
    });
  }

  /* ------------------------------------------------------------------ *
   *  15. 클래스/메서드 오류 (NoClassDefFoundError 등)
   * ------------------------------------------------------------------ */
  function classRule(model) {
    var hit = null, kind = null;
    var excs = model.exceptions;
    // 깊은 Caused by를 우선 (ExceptionInInitializerError의 원인일 수 있음)
    for (var i = excs.length - 1; i >= 0; i--) {
      var c = excs[i].cls;
      if (/NoClassDefFoundError|ClassNotFoundException/.test(c)) { hit = excs[i]; kind = 'missing'; break; }
      if (/NoSuchMethodError|NoSuchFieldError|AbstractMethodError|IncompatibleClassChangeError|BootstrapMethodError/.test(c)) { hit = excs[i]; kind = 'incompatible'; break; }
    }
    if (!hit) {
      for (var j = 0; j < excs.length; j++) {
        if (/ExceptionInInitializerError/.test(excs[j].cls)) { hit = excs[j]; kind = 'init'; break; }
      }
    }
    if (!hit) return null;

    var top = topSuspects(model, 2, '의심 모드');
    var suspects = top.list;
    var s0 = suspects.length ? suspects[0] : null;
    var missingCls = null;
    if (kind === 'missing') {
      var cm = (hit.message || '').match(/([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)/);
      if (cm) missingCls = cm[1];
      // 이 클래스가 모드 패키지에 속하면 다른 모드를 지목할 수도 있지만, 첫 모드 프레임을 우선한다.
    }
    var excShort = hit.cls.split('.').pop() + (hit.message ? ': ' + hit.message.slice(0, 120) : '');
    var title, desc, steps;
    if (kind === 'missing') {
      title = s0 ? '클래스를 찾지 못했습니다 — ' + (s0.name || s0.id) + ' 모드의 의존성이 빠졌을 가능성이 큽니다' : '클래스를 찾지 못했습니다 — 모드 jar가 빠졌거나 손상되었습니다';
      desc = '`' + hit.cls.split('.').pop() + '`' + (hit.message ? ' (' + hit.message.slice(0, 160) + ')' : '') + ': 어떤 클래스가 없다는 뜻입니다. ' + (s0 ? '**' + (s0.name || s0.id) + '** 모드가 실행되면서 필요한 클래스를 찾지 못했습니다. 보통 그 모드가 요구하는 라이브러리(의존 모드)가 빠졌거나 다른 모드 버전과 맞지 않을 때 발생합니다.' : '모드가 실행되면서 필요한 클래스를 찾지 못했습니다. 의존 모드가 빠졌거나 jar 파일이 손상되었을 때 발생합니다.');
      steps = [
        { title: '의존 모드 설치', body: 'Fabric API, Architectury API, Cloth Config, GeckoLib, Cardinal Components, YACL 등 라이브러리 모드가 빠지면 이 오류가 납니다.' + (s0 ? ' `' + s0.id + '`의 Modrinth 페이지에서 Dependencies(필요한 모드) 목록을 확인합니다.' : ''), link: s0 ? { label: 'Modrinth에서 ' + s0.id + ' 찾기', url: LINK.modrinth(s0.id) } : null },
        { title: 'jar가 제대로 받아졌는지 확인', body: 'mods 폴더에서 크기가 0KB이거나 너무 작은 jar를 다시 받습니다. zip 압축을 풀거나 안에 있는 파일 이름을 바꾸면 안 됩니다.' },
        { title: '버전 맞추기', body: '모드와 라이브러리 모드가 모두 Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + (model.info.loaderLabel || 'Fabric') + '용인지 jar 이름으로 확인합니다.' },
        { title: '중복 파일 확인', body: '같은 모드의 옛 버전 jar가 함께 있으면 클래스가 섞일 수 있습니다. 최신 하나만 남깁니다.' },
        { title: '그래도 안 되면', body: '최근에 추가한 모드부터 하나씩 빼면서 이분 탐색합니다.' }
      ];
    } else if (kind === 'incompatible') {
      title = s0 ? (s0.name || s0.id) + ' 모드가 게임·다른 모드와 버전이 맞지 않습니다' : '모드 버전이 게임·다른 모드와 맞지 않습니다';
      desc = '`' + excShort + '` — 모드가 기대한 메서드·필드가 실제 클래스에 없다는 뜻입니다. 모드가 이 Minecraft 버전 또는 다른 모드·라이브러리 버전과 맞지 않을 때 발생합니다.' + (s0 ? ' 스택트레이스 기준으로는 **' + (s0.name || s0.id) + '** 모드가 가장 의심됩니다.' : '');
      steps = [
        { title: s0 ? (s0.name || s0.id) + ' 모드 최신으로' : '의심 모드 최신으로', body: 'Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + (model.info.loaderLabel || 'Fabric') + ' ' + (model.info.loaderVersion || '') + '에 맞는 최신 jar를 받습니다.', link: s0 ? { label: 'Modrinth에서 ' + s0.id + ' 찾기', url: LINK.modrinth(s0.id) } : null },
        { title: '라이브러리 모드도 함께 업데이트', body: 'Fabric API, Architectury, GeckoLib 같은 라이브러리 모드를 최신으로 맞춥니다.' },
        { title: '최근에 업데이트한 모드 되돌리기', body: '오류 직전에 업데이트한 모드가 있으면 이전 버전으로 되돌립니다.' },
        { title: '같은 기능의 모드 중복 확인', body: '최적화·HUD·렌더링 모드가 둘이면 서로 같은 바닐라 메서드를 바꿔서 NoSuchMethodError가 날 수 있습니다.' },
        { title: '이분 탐색', body: 'mods 폴더의 절반을 빼면서 범인을 좁힙니다.' }
      ];
    } else {
      title = s0 ? (s0.name || s0.id) + ' 모드 초기화 중 오류가 발생했습니다' : '모드 초기화 중 오류가 발생했습니다';
      desc = '`ExceptionInInitializerError`는 모드의 정적 초기화 코드가 실패했다는 뜻입니다. 그 안쪽 원인(`Caused by`)이 진짜 오류이고, 의존 모드 누락·설정 파일 손상·버전 불일치가 흔합니다.' + (s0 ? ' **' + (s0.name || s0.id) + '** 모드가 의심됩니다.' : '');
      steps = [
        { title: '모드 업데이트·제거', body: s0 ? (s0.name || s0.id) + ' 모드를 최신 버전으로 업데이트하거나 빼 봅니다.' : '최근에 추가한 모드를 빼 봅니다.', link: s0 ? { label: 'Modrinth에서 ' + s0.id + ' 찾기', url: LINK.modrinth(s0.id) } : null },
        { title: '의존 모드·설정 확인', body: '요구하는 라이브러리 모드가 있는지, `config` 폴더의 해당 모드 설정 파일이 깨지지 않았는지 확인합니다. 설정 파일을 지우면 기본값으로 다시 만들어집니다.' },
        { title: '이분 탐색', body: 'mods 폴더의 절반을 빼면서 범인을 좁힙니다.' }
      ];
    }

    var evIdx = [hit.line];
    for (var f = 0; f < model.frames.length; f++) {
      if (model.frames[f].excIndex === hit.index) { evIdx.push(model.frames[f].line); if (evIdx.length >= 5) break; }
    }
    if (missingCls) { var ml = findLine(model, new RegExp(missingCls.split('.').pop().replace(/[$]/g, '\\$'))); if (ml >= 0) evIdx.push(ml); }

    return mk(kind === 'missing' ? 'class-missing' : kind === 'incompatible' ? 'class-incompatible' : 'initializer-error', 80, '클래스 · 버전 불일치', title, desc, s0 ? 86 : 76, '보통', {
      suspects: suspects, evidence: evOf(model, evIdx, 6), steps: steps
    });
  }

  /* ------------------------------------------------------------------ *
   *  16. 분류되지 않은 예외 · 의심 모드 · 알 수 없음
   * ------------------------------------------------------------------ */
  function genericExceptionRule(model) {
    var exc = model.topException;
    if (!exc) return null;
    var top = topSuspects(model, 2, '의심 모드');
    var suspects = top.list;
    var short = exc.cls.split('.').pop();
    var title = s0(suspects) + ' 예외: ' + short + (exc.message ? ' — ' + exc.message.slice(0, 60) : '');
    var desc = '`' + exc.cls + (exc.message ? ': ' + exc.message.slice(0, 200) : '') + '` 예외가 발생했습니다. 이 규칙 엔진이 정확히 분류하지 못한 패턴이지만, 아래 단계로 원인을 좁힐 수 있습니다.' + (suspects.length ? ' 스택트레이스 기준 의심 모드: **' + (suspects[0].name || suspects[0].id) + '**' : '');
    var steps = [
      { title: '최근에 바꾼 모드 되돌리기', body: '크래시 직전에 추가·업데이트·삭제한 모드가 있으면 되돌립니다.' + (suspects.length ? ' **' + (suspects[0].name || suspects[0].id) + '** 모드부터 의심합니다.' : '') },
      { title: '의심 모드 업데이트·제거', body: 'Minecraft ' + (model.info.minecraft || '현재 버전') + ' · ' + (model.info.loaderLabel || '') + '용 최신 버전인지 확인합니다.', link: suspects.length ? { label: 'Modrinth에서 ' + suspects[0].id + ' 찾기', url: LINK.modrinth(suspects[0].id) } : null },
      { title: '이분 탐색', body: 'mods 폴더의 절반을 빼고 실행해서 범인을 좁힙니다.' },
      { title: '로그를 더 정확히 확인하려면', body: '`crash-reports`의 가장 최근 `crash-*.txt` 전체를 붙여넣으면 `Description`·`Caused by`까지 함께 분석합니다.' }
    ];
    var evIdx = [exc.line];
    for (var f = 0; f < model.frames.length && evIdx.length < 6; f++) if (model.frames[f].excIndex === exc.index) evIdx.push(model.frames[f].line);
    return mk('generic-exception', 50, '기타 예외', title, desc, 45, '보통', {
      suspects: suspects, evidence: evOf(model, evIdx, 7), steps: steps
    });
  }

  function s0(list) { return list && list.length ? (list[0].name || list[0].id) : ''; }

  function suspectFallbackRule(model) {
    if (model.exceptions.length) return null;
    var top = topSuspects(model, 2, '의심 모드');
    if (!top.list.length) return null;
    var s = top.list[0];
    return mk('suspect-fallback', 40, '기타 예외', '가장 의심되는 모드는 ' + (s.name || s.id) + '입니다', '뚜렷한 오류 패턴은 없지만 스택트레이스·모드 목록에서 **' + (s.name || s.id) + '** (' + s.id + ') 모드가 가장 많이 언급됩니다.', 45, '보통', {
      suspects: top.list,
      evidence: evOf(model, model.frames.slice(0, 4).map(function (f) { return f.line; }), 5),
      steps: [
        { title: (s.name || s.id) + ' 모드 빼 보기', body: 'mods 폴더에서 이 모드를 임시로 빼고 실행합니다. 정상 실행되면 이 모드가 원인입니다.', link: { label: 'Modrinth에서 ' + s.id + ' 찾기', url: LINK.modrinth(s.id) } },
        { title: '업데이트 확인', body: 'Minecraft ' + (model.info.minecraft || '현재 버전') + '용 최신 버전이 있는지 확인합니다.' },
        { title: '로그 다시 붙여넣기', body: '`crash-reports`의 최신 crash 파일 전체를 붙여넣으면 더 정확히 찾을 수 있습니다.' }
      ]
    });
  }

  function unknownRule(model) {
    var kindHint = '';
    if (model.lines.length < 3) kindHint = '입력한 내용이 너무 짧습니다.';
    else if (model.kind === 'other') kindHint = '이 텍스트는 마인크래프트 크래시 리포트나 latest.log 형식이 아닌 것 같습니다.';
    else kindHint = '로그 형식은 맞지만 이 규칙 엔진이 아는 오류 패턴이 없었습니다.';
    return mk('unknown', 10, '분석 불가', '로그에서 크래시 원인을 찾지 못했습니다', kindHint + ' `crash-reports` 폴더의 `crash-*.txt` 파일이나 `logs/latest.log` 전체를 그대로 붙여넣어 주십시오.', 15, '보통', {
      evidence: evOf(model, [0, 1, 2], 3),
      steps: [
        { title: 'crash-report 찾기', body: LT(model).crashReports + ' 내용 전체를 복사합니다.' },
        { title: 'latest.log 넣어보기', body: '크래시 리포트가 없으면 인스턴스(공식 런처는 `%APPDATA%\\.minecraft`)의 `logs/latest.log` 전체를 붙여넣어 확인합니다.' }
      ]
    });
  }

  /* ------------------------------------------------------------------ *
   *  evaluate
   * ------------------------------------------------------------------ */
  var RULE_IDS = ['oom', 'java-version', 'fabric-missing-dependency', 'fabric-version-mismatch', 'fabric-resolution-failed',
    'forge-dependency', 'forge-modloading', 'duplicate-mod', 'sodium-optifine-conflict', 'mixin-error', 'ticking-entity',
    'world-corruption', 'glfw-opengl', 'gpu-memory', 'shader-compile', 'native-crash', 'exit-code-memory', 'exit-code-native',
    'exit-code', 'invalid-mod-file', 'class-missing', 'class-incompatible', 'initializer-error', 'generic-exception',
    'suspect-fallback', 'unknown'];

  function evaluate(model) {
    var out = [];
    function add(f) { if (Array.isArray(f)) f.forEach(function (x) { if (x) out.push(x); }); else if (f) out.push(f); }

    add(ruleOom(model));
    add(ruleJavaVersion(model));
    add(ruleFabricRequirements(model));
    add(ruleForge(model));
    add(ruleDuplicate(model));
    add(ruleSodiumOptifine(model));
    add(ruleMixin(model));
    add(ruleTicking(model));
    add(ruleWorldCorruption(model));
    add(ruleGlfw(model));
    add(ruleShader(model));
    add(ruleNativeCrash(model));

    var rootIds = {
      'oom': 1, 'java-version': 1, 'fabric-missing-dependency': 1, 'fabric-version-mismatch': 1, 'fabric-resolution-failed': 1,
      'forge-dependency': 1, 'forge-modloading': 1, 'duplicate-mod': 1, 'sodium-optifine-conflict': 1, 'mixin-error': 1,
      'ticking-entity': 1, 'world-corruption': 1, 'glfw-opengl': 1, 'gpu-memory': 1, 'shader-compile': 1, 'native-crash': 1
    };
    var hasRoot = out.some(function (f) { return rootIds[f.ruleId]; });
    if (!hasRoot) {
      var inv = ruleInvalidModFile(model);
      if (inv) { out.push(inv); hasRoot = true; }
    }
    if (!hasRoot) {
      var cr = classRule(model);
      if (cr) { out.push(cr); hasRoot = true; }
    }
    if (!hasRoot) add(genericExceptionRule(model));

    // 종료 코드는 항상 참고 정보로 추가
    var ex = exitCodeFinding(model);
    if (ex && !out.some(function (f) { return f.ruleId === ex.ruleId; })) out.push(ex);

    if (!out.length) {
      var fb = suspectFallbackRule(model);
      if (fb) out.push(fb);
      out.push(unknownRule(model));
    }

    // 중복 ruleId 제거 + 정렬
    var seen = {}, uniq = [];
    out.sort(function (a, b) { return (b.priority - a.priority) || (b.confidence - a.confidence); });
    out.forEach(function (f) { if (!seen[f.ruleId]) { seen[f.ruleId] = 1; uniq.push(f); } });
    return uniq;
  }

  var api = {
    evaluate: evaluate,
    scoreMods: scoreMods,
    requiredJavaForMc: requiredJavaForMc,
    JAVA_TABLE: JAVA_TABLE,
    RULE_IDS: RULE_IDS,
    RULE_COUNT: RULE_IDS.length
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  root.MCRules = api;
})(typeof window !== 'undefined' ? window : this);
