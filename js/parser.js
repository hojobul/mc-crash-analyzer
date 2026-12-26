/*!
 * 마크 오류 분석기 — 크래시 리포트 / latest.log 파서 (v1)
 * 순수 문자열 파싱. 네트워크 접근 없음.
 */
(function (root) {
  'use strict';

  var BUILTIN_IDS = {
    minecraft: 1, java: 1, fabricloader: 1, quilt_loader: 1,
    forge: 1, neoforge: 1, fml: 1, javafml: 1, lowcodefml: 1, mcp: 1
  };

  function splitLines(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  }

  /** 로그 앞의 [시각] [스레드/레벨]: 같은 접두사를 반복해서 떼어낸다.
   *  브래킷 뒤에 붙는 로거 이름 `(Modrinth):` · `(Minecraft) [..]` 형식도 함께 뗀다. */
  function stripLogPrefix(line) {
    var s = String(line);
    var guard = 0;
    while (guard < 4) {
      var m = s.match(/^\s*\[[^\]]{1,48}\]\s*:?\s*/);
      if (!m || m[0].length === 0) break;
      s = s.slice(m[0].length);
      guard++;
      // [14:02:11] [main/ERROR] (Modrinth): ...  /  [..] [main/ERROR] (Minecraft) [net.minecraft..]: ...
      var p = s.match(/^\([A-Za-z][A-Za-z0-9_.\- ]{0,40}\)(?:\s*:\s*|\s+(?=\[))/);
      if (p) s = s.slice(p[0].length);
    }
    return s;
  }

  function firstMatch(text, regex) {
    var m = text.match(regex);
    return m ? m[1].trim() : null;
  }

  function toInt(s) {
    var n = parseInt(s, 10);
    return isNaN(n) ? null : n;
  }

  function javaMajorOf(version) {
    if (!version) return null;
    var v = String(version).trim();
    var m = v.match(/^1\.(\d+)/);
    if (m) return parseInt(m[1], 10);
    m = v.match(/^(\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  /* ------------------------------------------------------------------ *
   *  모드 목록 파싱
   * ------------------------------------------------------------------ */
  function parseFabricMods(lines, mods, base) {
    for (var i = 0; i < lines.length; i++) {
      if (!/^\s*(?:Fabric|Quilt) Mods:\s*$/.test(lines[i])) continue;
      var headerIndent = (lines[i].match(/^\s*/) || [''])[0].length;
      for (var j = i + 1; j < lines.length; j++) {
        var ln = lines[j];
        if (/^\s*$/.test(ln)) break;
        var indent = (ln.match(/^\s*/) || [''])[0].length;
        if (indent <= headerIndent) break;
        var m = ln.trim().match(/^([A-Za-z0-9_\-]+):\s+(.+?)\s*$/);
        if (!m) continue;
        var id = m[1].toLowerCase();
        var rest = m[2];
        var name = rest;
        var ver = '';
        var sp = rest.lastIndexOf(' ');
        if (sp > 0) {
          name = rest.slice(0, sp).trim();
          ver = rest.slice(sp + 1).trim();
        }
        if (id === 'minecraft') { base.minecraft = base.minecraft || ver; continue; }
        if (id === 'fabricloader') { base.fabricLoader = base.fabricLoader || ver; continue; }
        if (id === 'quilt_loader') { base.quiltLoader = base.quiltLoader || ver; continue; }
        if (id === 'java') { base.java = base.java || ver; continue; }
        addMod(mods, { id: id, name: name, version: ver, fileName: null, source: 'fabric-mods' });
      }
      break;
    }
  }

  /** Fabric·Quilt Loader 의 `Loading N mods:` 목록.
   *  접두사 없는 줄(`\t- modid 1.0.0`)과, 런처 콘솔이 접두사를 붙여 감싼 줄
   *  (`[14:02:11] [main/INFO]: - modid 1.0.0`) 을 모두 받는다. */
  function parseFabricLogMods(lines, mods, base) {
    for (var i = 0; i < lines.length; i++) {
      var head = stripLogPrefix(lines[i]).trim();
      if (!/^Loading \d+ mods:$/.test(head)) continue;
      var started = false;
      for (var j = i + 1; j < lines.length; j++) {
        var raw = lines[j];
        var m = raw.match(/^\s*-\s+([A-Za-z0-9_\-]+)(?:\s+(.+?))?\s*$/);
        if (!m) {
          // 접두사가 붙은 줄: 같은 줄에서 한 번 더 시도한다.
          var body = stripLogPrefix(raw).trim();
          if (body !== raw.trim()) m = body.match(/^-\s+([A-Za-z0-9_\-]+)(?:\s+(.+?))?\s*$/);
        }
        if (!m) break;
        started = true;
        var id = m[1].toLowerCase();
        var ver = (m[2] || '').trim();
        if (id === 'minecraft') { base.minecraft = base.minecraft || ver; continue; }
        if (id === 'fabricloader') { base.fabricLoader = base.fabricLoader || ver; continue; }
        if (id === 'quilt_loader') { base.quiltLoader = base.quiltLoader || ver; continue; }
        if (id === 'java') { base.java = base.java || ver; continue; }
        if (!ver) continue; // "Loading mods" 목록의 버전 없는 줄은 건너뜀
        addMod(mods, { id: id, name: null, version: ver, fileName: null, source: 'fabric-log' });
      }
      if (started) break;
    }
  }

  /* NeoForge 26.x(FancyModLoader 12)의 새 Mod List 형식:
   *      Mod List:
   *		Name Version (Mod Id)
   *
   *		Iris 1.11.7+mc26.3 (iris)
   *		Minecraft 26.3 (minecraft)
   *		NeoForge 26.3.0.76 (neoforge)
   *		Sodium 0.9.3-alpha.1+mc26.3 (sodium)
   */
  function parseNeoForgeNameList(lines, start, mods, base) {
    var count = 0;
    for (var j = start; j < lines.length; j++) {
      var t = stripLogPrefix(lines[j]).trim();
      if (!t) continue;
      if (/^Name\s+Version\s+\(Mod Id\)$/i.test(t)) continue;
      var m = t.match(/^(.+?)\s+(\S+)\s+\(([a-z0-9_\-]+)\)$/i);
      if (!m) { if (count > 0) break; continue; }
      var name = m[1].trim(), ver = m[2].trim(), id = m[3].toLowerCase();
      if (id === 'minecraft') { base.minecraft = base.minecraft || ver; count++; continue; }
      if (id === 'neoforge') { if (!/\*/.test(ver)) base.neoforge = base.neoforge || ver; count++; continue; }
      if (id === 'forge') { base.forge = base.forge || ver; count++; continue; }
      if (BUILTIN_IDS[id]) { count++; continue; }
      addMod(mods, { id: id, name: name || null, version: /\*/.test(ver) ? '' : ver, fileName: null, state: null, source: 'neoforge-modlist' });
      count++;
    }
    return count;
  }

  function parseForgeModList(lines, mods, base) {
    for (var i = 0; i < lines.length; i++) {
      if (!/^Mod List:$/.test(stripLogPrefix(lines[i]).trim())) continue;
      var headerIndent = (lines[i].match(/^\s*/) || [''])[0].length;
      var j = i + 1;
      // 먼저 파이프(|) 구분 4~6열 형식인지 본다. (Forge·구 NeoForge)
      var isPipe = false;
      for (var p = j; p < Math.min(lines.length, j + 8); p++) {
        if (lines[p].indexOf('|') !== -1) { isPipe = true; break; }
        var pt = stripLogPrefix(lines[p]).trim();
        if (!pt) continue;
        if (/^Name\s+Version\s+\(Mod Id\)$/i.test(pt)) break;
      }
      if (!isPipe) {
        parseNeoForgeNameList(lines, j, mods, base);
        break;
      }
      for (; j < lines.length; j++) {
        var ln = lines[j];
        if (/^\s*$/.test(ln)) break;
        var indent = (ln.match(/^\s*/) || [''])[0].length;
        if (indent <= headerIndent) break;
        if (ln.indexOf('|') === -1) break;
        var cols = ln.split('|').map(function (c) { return c.trim(); });
        if (cols.length < 4) continue;
        var fileName = cols[0];
        var id, name, ver, state;
        if (cols.length >= 5) {
          name = cols[1]; id = cols[2]; ver = cols[3]; state = cols[4];
        } else {
          // 오래된 4열 형식: modid | name | version | state  또는 file | name | version
          if (/^[a-z0-9_\-]+$/.test(cols[1]) && cols[2] !== cols[1]) { name = cols[1]; id = cols[1]; ver = cols[2]; state = cols[3]; }
          else { name = cols[1]; id = cols[1].toLowerCase(); ver = cols[2]; state = cols[3]; }
        }
        id = String(id || '').toLowerCase();
        if (!id) continue;
        if (id === 'minecraft') { base.minecraft = base.minecraft || ver; continue; }
        if (id === 'forge') { base.forge = base.forge || ver; continue; }
        if (id === 'neoforge') { base.neoforge = base.neoforge || ver; continue; }
        if (BUILTIN_IDS[id]) continue;
        addMod(mods, { id: id, name: name || null, version: ver || '', fileName: fileName || null, state: state || null, source: 'forge-modlist' });
      }
      break;
    }
  }

  function addMod(mods, entry) {
    if (!entry.id) return;
    for (var i = 0; i < mods.length; i++) {
      if (mods[i].id !== entry.id) continue;
      // 같은 모드가 여러 목록에 나오면 더 많은 정보(파일명·이름)를 합친다.
      if (!mods[i].name && entry.name) mods[i].name = entry.name;
      if (!mods[i].version && entry.version) mods[i].version = entry.version;
      if (!mods[i].fileName && entry.fileName) mods[i].fileName = entry.fileName;
      if (!mods[i].state && entry.state) mods[i].state = entry.state;
      return;
    }
    mods.push(entry);
  }

  /* ------------------------------------------------------------------ *
   *  설명 · 예외 · 스택
   * ------------------------------------------------------------------ */
  function extractDescription(lines) {
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/^\s*Description:\s*(.+?)\s*$/);
      if (m) return { text: m[1], line: i };
    }
    return null;
  }

  function extractExceptions(lines) {
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var s = stripLogPrefix(lines[i]).trim();
      var isCause = false;
      if (/^Caused by:\s*/.test(s)) { isCause = true; s = s.replace(/^Caused by:\s*/, ''); }
      if (/^Suppressed:\s*/.test(s)) continue;
      s = s.replace(/^Exception in thread "[^"]*"\s+/, '');
      var m = s.match(/^((?:[A-Za-z_$][\w$]*\.)+[A-Za-z_$][\w$]*(?:Exception|Error|Throwable))(?::\s?([\s\S]*))?$/);
      if (!m) continue;
      var cls = m[1];
      var message = (m[2] || '').trim();
      // 스택 프레임의 메서드 서명처럼 보이는 건 제외 (예: "...FooException.bar(...)")
      if (/\(/.test(cls)) continue;
      out.push({ index: out.length, line: i, text: lines[i], stripped: s, cls: cls, message: message, isCause: isCause });
    }
    return out;
  }

  function extractFrames(lines, exceptions) {
    var frames = [];
    var excIdx = -1;
    var excByLine = {};
    for (var k = 0; k < exceptions.length; k++) excByLine[exceptions[k].line] = k;
    for (var i = 0; i < lines.length; i++) {
      if (excByLine[i] !== undefined) { excIdx = excByLine[i]; continue; }
      var s = stripLogPrefix(lines[i]).trim();
      var m = s.match(/^at\s+([A-Za-z0-9_$.<>\/]+)\(([^)]*)\)(?:\s*~?\[([^\]]*)\])?/);
      if (!m) continue;
      var jar = m[3] || '';
      jar = jar.replace(/:\?$/, '').replace(/:$/, '').trim();
      frames.push({ line: i, cls: m[1], loc: m[2], jar: jar, excIndex: excIdx });
    }
    return frames;
  }

  /* ------------------------------------------------------------------ *
   *  Fabric 요구사항 문장
   * ------------------------------------------------------------------ */
  function parseFabricRequirement(line) {
    var s = stripLogPrefix(line).trim().replace(/^-+\s*/, '');
    if (!/requires\b/i.test(s)) return null;
    if (!/which is missing|is incompatible|but only|conflicts with|breaks/i.test(s)) return null;

    var base = s.match(/Mod '(.+?)' \(([A-Za-z0-9_\-]+)\)\s*(.*)$/);
    if (base) {
      var name = base[1], id = base[2], rest = base[3];
      var version = null, tail = null;
      var vr = rest.match(/^([^\s]+)\s+requires\s+([\s\S]*)$/i);
      if (vr) { version = vr[1]; tail = vr[2]; }
      else {
        var tr = rest.match(/^requires\s+([\s\S]*)$/i);
        if (!tr) return null;
        tail = tr[1];
      }
      // 1) version X (or later) of Y
      var m1 = tail.match(/^version\s+(.+?)\s+of\s+'?([A-Za-z0-9_\-]+)'?(?:\s*\([^)]*\))?/i);
      if (m1) return { name: name, id: id.toLowerCase(), version: version, range: m1[1].trim(), depId: m1[2].toLowerCase(), depName: null };
      // 2) any version of Y
      var m2 = tail.match(/^any version of\s+'?([A-Za-z0-9_\-]+)'?(?:\s*\([^)]*\))?/i);
      if (m2) return { name: name, id: id.toLowerCase(), version: version, range: null, depId: m2[1].toLowerCase(), depName: null };
      // 3) mod 'Name' (depid)
      var m3 = tail.match(/^(?:mod\s+)?'?([^']+?)'?\s*\(([A-Za-z0-9_\-]+)\)/i);
      if (m3) return { name: name, id: id.toLowerCase(), version: version, range: null, depId: m3[2].toLowerCase(), depName: m3[1].trim() };
      // 4) bare dep id
      var m4 = tail.match(/^(?:any version of\s+)?'?([A-Za-z0-9_\-]+)'?(?:,|\s+which is missing|\s+but only)/i);
      if (m4) return { name: name, id: id.toLowerCase(), version: version, range: null, depId: m4[1].toLowerCase(), depName: null };
      return null;
    }
    // "Mod X requires Y, which is missing!"
    var g = s.match(/^Mod\s+'?(.+?)'?\s+requires\s+version\s+(.+?)\s+of\s+'?([A-Za-z0-9_\-]+)'?/i);
    if (g) return { name: g[1].trim(), id: null, version: null, range: g[2].trim(), depId: g[3].toLowerCase(), depName: null };
    g = s.match(/^Mod\s+'?(.+?)'?\s+requires\s+'?([A-Za-z0-9_\-]+)'?[,\s]+which is missing/i);
    if (g) return { name: g[1].trim(), id: null, version: null, range: null, depId: g[2].toLowerCase(), depName: null };
    return null;
  }

  function extractFabricRequirements(lines) {
    var out = [];
    var seen = {};
    for (var i = 0; i < lines.length; i++) {
      var r = parseFabricRequirement(lines[i]);
      if (!r || !r.depId) continue;
      var key = (r.id || r.name) + '>' + r.depId + '>' + (r.range || '');
      if (seen[key]) continue;
      seen[key] = 1;
      r.line = i;
      r.text = lines[i];
      out.push(r);
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  Forge / NeoForge 의존성
   * ------------------------------------------------------------------ */
  function extractForgeDependencies(lines) {
    var out = [];
    var re = /Mod ID:\s*'([^']+)',\s*Requested by:\s*'([^']+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']*)'/i;
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(re);
      if (!m) continue;
      var key = m[1] + '>' + m[2] + '>' + m[4];
      if (out.some(function (o) { return o.key === key; })) continue;
      out.push({ key: key, modId: m[1].toLowerCase(), requestedBy: m[2].toLowerCase(), range: m[3], actual: m[4], line: i, text: lines[i] });
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  중복 모드
   * ------------------------------------------------------------------ */
  function extractDuplicates(lines) {
    var out = [];
    var pats = [
      /duplicate mod(?:s| ids?| id)?\b[^A-Za-z0-9_\-]{0,6}([A-Za-z0-9_\-]+)/i,
      /found duplicate mods?:?\s*\[?['"]?([A-Za-z0-9_\-]+)/i,
      /duplicated mod id:?\s*['"]?([A-Za-z0-9_\-]+)/i,
      /mod id ['"]?([A-Za-z0-9_\-]+)['"]? is (?:already )?(?:taken|duplicated|registered)/i,
      /two or more mods (?:share|use) the same (?:mod )?id:?\s*['"]?([A-Za-z0-9_\-]+)/i
    ];
    for (var i = 0; i < lines.length; i++) {
      var s = stripLogPrefix(lines[i]).trim();
      if (!/duplicat|already taken|same (?:mod )?id/i.test(s)) continue;
      for (var p = 0; p < pats.length; p++) {
        var m = s.match(pats[p]);
        if (m) {
          var id = m[1].toLowerCase();
          if (id === 'mods' || id === 'mod' || id === 'ids' || id === 'id') continue;
          if (!out.some(function (o) { return o.id === id; })) out.push({ id: id, line: i, text: lines[i] });
          break;
        }
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  Mixin 정보
   * ------------------------------------------------------------------ */
  function extractMixin(lines) {
    var info = { present: false, fromMods: [], configs: [], lines: [] };
    var kw = /MixinApplyError|MixinTransformerError|InvalidMixinException|MixinInjectionException|InjectionError|InvalidInjectionException|MixinInitialisationError|Critical injection failure|Mixin config .{0,60}(?:failed|could not)|org\.spongepowered\.asm\.mixin\.(?:throwables|transformer|injection)|Unable to apply mixin|Mixin apply failed|mixin apply failed/i;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var hit = kw.test(ln);
      if (hit) {
        info.present = true;
        if (info.lines.length < 12) info.lines.push({ line: i, text: ln });
      }
      var fr, reFrom = /from mod\s+([A-Za-z0-9_\-]+)/gi;
      while ((fr = reFrom.exec(ln))) {
        var fm = fr[1].toLowerCase();
        if (info.fromMods.indexOf(fm) === -1) info.fromMods.push(fm);
      }
      var cm, reCfg = /([A-Za-z0-9_\-]+)\.mixins?(?:\.[A-Za-z0-9_\-]+)?\.json/gi;
      while ((cm = reCfg.exec(ln))) {
        var tok = cm[1].toLowerCase();
        if (info.configs.indexOf(tok) === -1) info.configs.push(tok);
      }
      var cm2, reCfg2 = /\bmixins\.([A-Za-z0-9_\-]+)\.json/gi;
      while ((cm2 = reCfg2.exec(ln))) {
        var tok2 = cm2[1].toLowerCase();
        if (info.configs.indexOf(tok2) === -1) info.configs.push(tok2);
      }
      if (hit && /mixin/i.test(ln)) {
        // hit 줄은 이미 추가됨
      }
    }
    return info;
  }

  function extractSuspectedSection(lines) {
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      if (!/^\s*Suspected Mods?:\s*(.*)$/i.test(lines[i])) continue;
      var inline = lines[i].replace(/^\s*Suspected Mods?:\s*/i, '').trim();
      var scan = function (s) {
        var m = s.match(/^(.+?)\s*\(([A-Za-z0-9_\-]+)\)\s*$/);
        if (m) out.push({ name: m[1].trim(), id: m[2].toLowerCase(), line: i });
      };
      if (inline) scan(inline);
      for (var j = i + 1; j < lines.length; j++) {
        if (/^\s*$/.test(lines[j])) break;
        if (!/^\s+/.test(lines[j])) break;
        var t = lines[j].trim();
        var mm = t.match(/^(.+?)\s*\(([A-Za-z0-9_\-]+)\)\s*$/);
        if (mm) out.push({ name: mm[1].trim(), id: mm[2].toLowerCase(), line: j });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   *  월드 / 엔티티 정보
   * ------------------------------------------------------------------ */
  function extractTicking(lines, description) {
    var desc = description ? description.text : '';
    var kind = null;
    if (/^Ticking entity/i.test(desc)) kind = 'entity';
    else if (/^Ticking (?:block entity|tile entity)/i.test(desc)) kind = 'block';
    else if (/^Ticking player/i.test(desc)) kind = 'player';
    var hasEntityBlock = lines.some(function (l) { return /^-- Entity being ticked --/.test(l.trim()); });
    var hasBlockBlock = lines.some(function (l) { return /^-- (?:Block entity|Tile entity) being ticked --/i.test(l.trim()); });
    if (!kind && hasEntityBlock) kind = 'entity';
    if (!kind && hasBlockBlock) kind = 'block';
    if (!kind) return null;

    var out = { kind: kind, entityType: null, entityName: null, classPath: null, exact: null, block: null, namespace: null, blockName: null, lines: [] };
    var i, m;
    // Description 줄
    if (description) out.lines.push(description.line);
    for (i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (/^-- Entity being ticked --/.test(ln.trim())) { out.lines.push(i); continue; }
      if (/^-- (?:Block entity|Tile entity) being ticked --/i.test(ln.trim())) { out.lines.push(i); continue; }
      if ((m = ln.match(/^\s*Entity Type:\s*([^\s(]+)\s*(?:\(([^)]+)\))?/))) {
        out.entityType = m[1]; out.classPath = m[2] || out.classPath; out.lines.push(i);
      } else if ((m = ln.match(/^\s*Entity Name:\s*(.+?)\s*$/))) {
        out.entityName = m[1]; out.lines.push(i);
      } else if (/^\s*Entity ID:/.test(ln)) {
        out.lines.push(i);
      } else if (/^\s*Entity UUID:/.test(ln)) {
        out.lines.push(i);
      } else if ((m = ln.match(/^\s*Exact location:\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/))) {
        out.exact = { x: parseFloat(m[1]), y: parseFloat(m[2]), z: parseFloat(m[3]) }; out.lines.push(i);
      } else if ((m = ln.match(/^\s*Block location:\s*World:\s*\((-?\d+),\s*(-?\d+),\s*(-?\d+)\)/))) {
        out.block = { x: parseInt(m[1], 10), y: parseInt(m[2], 10), z: parseInt(m[3], 10) }; out.lines.push(i);
      } else if ((m = ln.match(/^\s*Location:\s*World:\s*\((-?\d+),\s*(-?\d+),\s*(-?\d+)\)/))) {
        if (!out.block) out.block = { x: parseInt(m[1], 10), y: parseInt(m[2], 10), z: parseInt(m[3], 10) };
        out.lines.push(i);
      } else if (kind === 'block' && (m = ln.match(/^\s*Name:\s*(.+?)\s*$/))) {
        out.blockName = m[1].split('//')[0].trim(); out.lines.push(i);
      } else if (kind === 'block' && (m = ln.match(/^\s*Block:\s*(.+?)\s*$/))) {
        if (!out.blockName) out.blockName = m[1].split('//')[0].trim();
      }
    }
    var nsSource = out.entityType || out.blockName || '';
    var ns = nsSource.match(/^([a-z0-9_\-]+):/i);
    if (ns && !/^minecraft$/i.test(ns[1])) out.namespace = ns[1].toLowerCase();
    return out;
  }

  function extractChunkCoords(lines) {
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/(?:Chunk|chunk).{0,40}?(?:at|pos(?:ition)?|location)[:\s(]+(-?\d+),\s*(-?\d+)/);
      if (m) return { chunkX: parseInt(m[1], 10), chunkZ: parseInt(m[2], 10), line: i };
      m = lines[i].match(/Block location:\s*World:\s*\((-?\d+),\s*(-?\d+),\s*(-?\d+)\)/);
      if (m) return { blockX: parseInt(m[1], 10), blockZ: parseInt(m[3], 10), line: i };
      m = lines[i].match(/Exact location:\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/);
      if (m) return { blockX: Math.floor(parseFloat(m[1])), blockZ: Math.floor(parseFloat(m[3])), line: i };
    }
    return null;
  }

  /* ------------------------------------------------------------------ *
   *  환경 정보
   * ------------------------------------------------------------------ */
  function extractMinecraft(text, base) {
    var m;
    if (base.minecraft) return base.minecraft;
    if ((m = text.match(/Minecraft Version(?: ID)?:\s*([0-9][\w.\-+]*)/))) return m[1];
    if ((m = text.match(/Loading Minecraft\s+([0-9][\w.\-+]*)\s+with/i))) return m[1];
    if ((m = text.match(/Launching Minecraft\s+([0-9][\w.\-+]*)/i))) return m[1];
    if ((m = text.match(/Minecraft\s+([0-9][\w.\-+]*)\s+\(fabric-loader-/i))) return m[1];
    if ((m = text.match(/--fml\.mcVersion[,=\s]+([0-9][\w.\-+]*)/i))) return m[1];
    if ((m = text.match(/Launched Version:\s*fabric-loader-[\d.]+(?:[-+][\w.]+)?-([0-9][\w.\-+]*)/))) return m[1];
    if ((m = text.match(/Launched Version:\s*([0-9][\w.\-+]*?)-(?:forge|neoforge)-/i))) return m[1];
    if ((m = text.match(/Starting minecraft server version\s+([0-9][\w.\-+]*)/i))) return m[1];
    if ((m = text.match(/Minecraft\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/))) return m[1];
    return null;
  }

  function extractLoader(text, base, mods) {
    var m;
    var launched = firstMatch(text, /Launched Version:\s*([^\n]+)/);
    if (launched) {
      if ((m = launched.match(/fabric-loader-([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:\+[\w.]+)?)/i))) return { type: 'fabric', version: m[1] };
      if ((m = launched.match(/quilt-loader-([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i))) return { type: 'quilt', version: m[1] };
      if ((m = launched.match(/neoforge-([0-9]+(?:\.[0-9]+){1,3})/i))) return { type: 'neoforge', version: m[1] };
      if ((m = launched.match(/forge-([0-9]+(?:\.[0-9]+){1,3})/i))) return { type: 'forge', version: m[1] };
    }
    if ((m = text.match(/--fml\.neoForgeVersion[,=\s]+([\w.\-+]+)/i))) return { type: 'neoforge', version: m[1] };
    if ((m = text.match(/--fml\.forgeVersion[,=\s]+([\w.\-+]+)/i))) return { type: 'forge', version: m[1] };
    if ((m = text.match(/fabric-loader-([0-9]+\.[0-9]+(?:\.[0-9]+)?(?:\+[\w.]+)?)/i))) return { type: 'fabric', version: m[1] };
    if ((m = text.match(/Fabric Loader\s+([0-9][\w.\-+]*)/i))) return { type: 'fabric', version: m[1] };
    if ((m = text.match(/Quilt Loader\s+([0-9][\w.\-+]*)/i))) return { type: 'quilt', version: m[1] };
    if (base.fabricLoader) return { type: 'fabric', version: base.fabricLoader };
    if (base.quiltLoader) return { type: 'quilt', version: base.quiltLoader };
    if (base.neoforge) return { type: 'neoforge', version: base.neoforge };
    if (base.forge) return { type: 'forge', version: base.forge };
    if (mods.some(function (x) { return x.id === 'neoforge'; })) return { type: 'neoforge', version: null };
    // NeoForge 26.x: Mod List 의 버전이 가려져 있어도 `neoforge-26.3.0.76-universal.jar` 파일명에서 뽑는다.
    if ((m = text.match(/neoforge-([0-9]+(?:\.[0-9]+){1,3})(?:-universal)?\.jar/i))) return { type: 'neoforge', version: m[1] };
    if ((m = text.match(/NeoForge\s+(?:version\s+)?v?([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?)/i))) return { type: 'neoforge', version: m[1] };
    if ((m = text.match(/neoforge-([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i))) return { type: 'neoforge', version: m[1] };
    if ((m = text.match(/forge-([0-9]+\.[0-9]+\.[0-9]+)/i))) return { type: 'forge', version: m[1] };
    if ((m = text.match(/Client brand changed to '([a-z]+)'/i))) {
      var brand = m[1].toLowerCase();
      if (brand === 'fabric' || brand === 'forge' || brand === 'neoforge' || brand === 'quilt') return { type: brand, version: null };
    }
    return { type: 'vanilla', version: null };
  }

  /* ------------------------------------------------------------------ *
   *  런처 탐지 (Modrinth App · Prism Launcher · CurseForge · MultiMC · 공식)
   * ------------------------------------------------------------------ */
  var LAUNCHER_CUES = [
    {
      id: 'modrinth', name: 'Modrinth App',
      res: [/ModrinthApp[\\/]/i, /ModrinthApp/i, /com\.modrinth\.theseus/i, /theseus[\\/]profiles/i, /profiles[\\/][^\\/\r\n]+[\\/](?:logs|mods|saves|crash-reports)[\\/]/i, /com\.modrinth\.theseus\.MinecraftLaunch/]
    },
    {
      id: 'prism', name: 'Prism Launcher',
      res: [/PrismLauncher/i, /Prism Launcher/i, /org\.prismlauncher/i]
    },
    {
      id: 'curseforge', name: 'CurseForge',
      res: [/curseforge[\\/]minecraft[\\/]Instances/i, /curseforge[\\/]minecraft[\\/]Install/i, /curseforge[\\/]minecraft/i, /Install[\\/]runtime[\\/]/i, /CurseForge App/i]
    },
    {
      id: 'multimc', name: 'MultiMC',
      res: [/MultiMC/i, /org\.multimc/i, /\.multimc/i]
    },
    {
      id: 'official', name: '공식 런처',
      res: [/[\\/]\.minecraft(?:[\\/]|["'\s]|$)/i, /%APPDATA%[\\/]\.minecraft/i, /Application Support[\\/]minecraft/i]
    }
  ];

  function extractLauncher(lines) {
    // 1) 한 줄 안에서 먼저 맞는 라우터를 줄 순서대로 찾는다 (경로·헤더·스택이 그 줄에 있으면 근거 줄 번호로 남긴다).
    for (var c = 0; c < LAUNCHER_CUES.length; c++) {
      var cue = LAUNCHER_CUES[c];
      for (var i = 0; i < lines.length; i++) {
        var ln = lines[i];
        if (ln.length < 4) continue;
        for (var r = 0; r < cue.res.length; r++) {
          if (cue.res[r].test(ln)) {
            // Prism·MultiMC·Modrinth 의 `instances/x/.minecraft` 는 공식 런처보다 먼저 걸러진다.
            return { id: cue.id, name: cue.name, line: i };
          }
        }
      }
    }
    return { id: null, name: null, line: null };
  }

  function extractJava(text, base) {
    var m;
    if ((m = text.match(/Java Version:\s*([0-9][\w.\-+]*)(?:,\s*([^\n]+))?/))) {
      return { version: m[1], vendor: m[2] ? m[2].trim() : null };
    }
    if ((m = text.match(/Java is\s+([^,\n]+),\s*version\s+([0-9][\w.\-+]*),\s*running on\s+([^,\n]+)(?:,\s*installed at\s+([^\n]+))?/i))) {
      return { version: m[2], vendor: m[1].trim(), osFromJava: m[3].trim() };
    }
    if (base.java) return { version: base.java, vendor: null };
    return { version: null, vendor: null };
  }

  function extractOs(text, javaInfo) {
    var m = text.match(/Operating System:\s*([^\n]+)/);
    if (m) return m[1].trim();
    if (javaInfo.osFromJava) return javaInfo.osFromJava;
    m = text.match(/running on\s+(Windows[^,\n]+|Mac OS[^,\n]+|Linux[^,\n]+)/i);
    return m ? m[1].trim() : null;
  }

  function extractMemory(text) {
    var m = text.match(/Memory:\s*\d+ bytes \((\d+) MiB\)\s*\/\s*\d+ bytes \((\d+) MiB\)\s*up to\s*\d+ bytes \((\d+) MiB\)/);
    if (m) return { usedMiB: parseInt(m[1], 10), totalMiB: parseInt(m[2], 10), maxMiB: parseInt(m[3], 10) };
    var x = text.match(/-Xmx(\d+)([mMgG])/);
    if (x) {
      var n = parseInt(x[1], 10);
      var mb = x[2].toLowerCase() === 'g' ? n * 1024 : n;
      return { usedMiB: null, totalMiB: null, maxMiB: mb };
    }
    return null;
  }

  function extractExitCode(lines) {
    var code = null, line = null;
    var pats = [
      /Exit code:\s*(-?\d+)/i,
      /Process exited with (?:code|exit code)[:\s]+(-?\d+)/i,
      /\bexit(?:ed)?(?: with)? code[:\s]+(-?\d+)/i,
      /exited with code\s+(-?\d+)/i,
      /Minecraft (?:process )?exited with (?:exit ?code|exit code|code)[:\s]+(-?\d+)/i,
      /종료 코드[:\s]+(-?\d+)/
    ];
    for (var i = 0; i < lines.length; i++) {
      var s = lines[i];
      for (var p = 0; p < pats.length; p++) {
        var m = s.match(pats[p]);
        if (m) { code = parseInt(m[1], 10); line = i; }
      }
    }
    return code === null ? null : { code: code, line: line };
  }

  function extractLauncherHints(lines) {
    var hints = { crashedWhilst: null, error: null, crashedWhilstLine: null, errorLine: null };
    for (var i = 0; i < lines.length; i++) {
      var s = stripLogPrefix(lines[i]).trim();
      var m = s.match(/^The game crashed whilst (.+)$/i);
      if (m) { hints.crashedWhilst = m[1].trim(); hints.crashedWhilstLine = i; }
      m = s.match(/^Error:\s*(.+)$/);
      if (m && /(?:Exception|Error|Throwable)/.test(m[1])) { hints.error = m[1].trim(); hints.errorLine = i; }
    }
    return hints;
  }

  function detectKind(text, lines) {
    if (/---- Minecraft Crash Report ----/.test(text)) return 'crash-report';
    var bracketed = 0;
    for (var i = 0; i < Math.min(lines.length, 40); i++) {
      if (/^\s*\[\d{2}:\d{2}:\d{2}/.test(lines[i]) || /^\s*\[[^\]]+\/\w+\]:/.test(lines[i])) bracketed++;
    }
    if (bracketed >= 3) return 'log';
    if (/Exit code|Process exited with|exited with (?:exit ?code|exit code|code)|Minecraft exited|Game crashed/i.test(text)) return 'launcher-log';
    if (/-- System Details --/.test(text) && /Description:/.test(text)) return 'crash-report';
    return 'other';
  }

  /* ------------------------------------------------------------------ *
   *  parse
   * ------------------------------------------------------------------ */
  function parse(input) {
    var raw = String(input == null ? '' : input).replace(/^\uFEFF/, '');
    var text = raw.replace(/\r\n?/g, '\n');
    var lines = text.split('\n');
    var mods = [];
    var base = {};

    // 모드 목록 (Fabric Mods → Forge Mod List → Fabric 로그 순, 중복은 합침)
    parseFabricMods(lines, mods, base);
    parseForgeModList(lines, mods, base);
    parseFabricLogMods(lines, mods, base);

    var description = extractDescription(lines);
    var exceptions = extractExceptions(lines);
    var frames = extractFrames(lines, exceptions);
    var fabricReqs = extractFabricRequirements(lines);
    var forgeDeps = extractForgeDependencies(lines);
    var duplicates = extractDuplicates(lines);
    var mixin = extractMixin(lines);
    var suspected = extractSuspectedSection(lines);
    var ticking = extractTicking(lines, description);
    var chunks = extractChunkCoords(lines);
    var javaInfo = extractJava(text, base);
    var loader = extractLoader(text, base, mods);
    var minecraft = extractMinecraft(text, base);
    var exit = extractExitCode(lines);
    var hints = extractLauncherHints(lines);
    var launcher = extractLauncher(lines);

    var topExc = null, deepestCause = null;
    for (var i = 0; i < exceptions.length; i++) {
      if (!exceptions[i].isCause && !topExc) topExc = exceptions[i];
      if (exceptions[i].isCause) deepestCause = exceptions[i];
    }

    var info = {
      minecraft: minecraft,
      loaderType: loader.type,
      loaderVersion: loader.version,
      javaVersion: javaInfo.version,
      javaMajor: javaMajorOf(javaInfo.version),
      javaVendor: javaInfo.vendor,
      os: extractOs(text, javaInfo),
      modCount: mods.length,
      memory: extractMemory(text),
      exitCode: exit ? exit.code : null,
      exitCodeLine: exit ? exit.line : null,
      description: description ? description.text : null,
      isModded: /Is Modded:\s*(Definitely|Unknown|Definitely; [^\n]+)/.exec(text) ? true : null,
      exception: topExc ? topExc.cls + (topExc.message ? ': ' + topExc.message : '') : (hints.error || null),
      exceptionClass: topExc ? topExc.cls : null,
      exceptionMessage: topExc ? topExc.message : null,
      deepestCause: deepestCause ? deepestCause.cls + (deepestCause.message ? ': ' + deepestCause.message : '') : null,
      launcherHint: hints.crashedWhilst,
      launcherError: hints.error,
      launcher: launcher.id,
      launcherLabel: launcher.name,
      launcherLine: launcher.line
    };
    info.loaderLabel = ({ fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt', vanilla: '바닐라' })[loader.type] || loader.type;

    return {
      raw: raw, text: text, lines: lines, kind: detectKind(text, lines),
      info: info, mods: mods, base: base,
      description: description, exceptions: exceptions, topException: topExc, deepestCause: deepestCause,
      frames: frames, fabricReqs: fabricReqs, forgeDeps: forgeDeps, duplicates: duplicates,
      mixin: mixin, suspected: suspected, ticking: ticking, chunks: chunks, hints: hints
    };
  }

  var api = {
    parse: parse,
    stripLogPrefix: stripLogPrefix,
    javaMajorOf: javaMajorOf,
    splitLines: splitLines
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  root.MCParser = api;
})(typeof window !== 'undefined' ? window : this);
