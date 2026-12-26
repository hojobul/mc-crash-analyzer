# ⛏ 마크 오류 분석기 — Minecraft Crash Log Analyzer (Korean)

마인크래프트 자바 에디션 크래시 리포트(`crash-*.txt`)와 `latest.log`, mclo.gs 링크를 붙여넣으면
원인 모드·예외·좌표·종료 코드와 한국어 해결 순서를 정리해 주는 도구입니다.
**모든 분석은 브라우저 안에서만** 돌아가고 로그는 어디로도 전송되지 않습니다.

**Live ▶ https://hojobul.github.io/mc-crash-analyzer/**

빌드 도구·프레임워크·서버 없이 `index.html` + `styles.css` + `js/*.js` 정적 파일만으로 동작합니다.

## Features

- **100% 로컬 분석** — 로그 원문은 브라우저 밖으로 나가지 않습니다. 서버로 보내는 것은 아무것도 없습니다.
  (Pretendard 글꼴 CDN과, 사용자가 직접 넣은 mclo.gs 링크의 원문 조회만 외부 요청입니다.)
- **여러 입력** — 붙여넣기, `.txt` / `.log` 파일 선택·드래그 앤 드롭, `Ctrl/⌘ + Enter` 실행.
- **mclo.gs 링크** — `https://mclo.gs/<id>` 한 줄을 넣고 분석하면 원문만 받아 같은 엔진으로 분석합니다.
- **런처 감지** — Modrinth App · Prism Launcher · CurseForge · MultiMC · 공식 런처를 로그 경로로 판별해
  mods 폴더·Java 설정·RAM·로그 위치 안내를 런처에 맞게 바꿔 줍니다.
- **로더 지원** — Fabric · Quilt · Forge · NeoForge · 바닐라. NeoForge 26.x 새 `Mod List:` 형식과
  4자리 버전(`26.3.0.76`)도 읽습니다.
- **진단 규칙 26종** — 아래 표 참고. 1순위 원인 + `함께 확인할 것`으로 보여 주고 확실도(%)·난이도를 붙입니다.
- **개인정보 자동 마스킹 (기본 ON)** — 사용자명·경로·런처 인스턴스 이름·IPv4·UUID·세션 토큰·서버 주소를
  `[사용자]` `[경로]` `[인스턴스]` `[IP]` `[UUID]` `[토큰]` `[서버주소]`로 바꿔 보여 줍니다.
- **한국어 요약 복사** — 디스코드·카페·한마포에 붙여넣을 수 있는 진단 요약과 마스킹된 근거 로그를 복사합니다.
- **근거 로그 뷰어** — 원본 줄 번호와 마스킹된 로그를 함께 보여 줍니다.
- **테마·반응형** — 라이트/다크 테마(`prefers-color-scheme` 자동, 수동 토글), 모바일 390px 대응,
  키보드 포커스·`prefers-reduced-motion`·인쇄 스타일 지원.

### 진단 규칙 (26종)

| 우선순위 | ruleId | 감지 대상 |
|---|---|---|
| 100 | `oom` | `OutOfMemoryError` → 현재 힙·모드 수 기반 `-Xmx` 권장 |
| 98 | `java-version` | `UnsupportedClassVersionError` → 클래스 파일 ↔ Java 버전 표 |
| 96 | `fabric-missing-dependency` | Fabric/Quilt 의존 모드 누락·버전 불일치 |
| 95 | `fabric-version-mismatch` | 모드가 요구하는 `minecraft` / `fabricloader` / `java` 버전 불일치 |
| 94 | `forge-dependency` | Forge/NeoForge 필수 의존성 누락·버전 불일치 |
| 93 | `duplicate-mod` | 중복 모드 id |
| 92 | `sodium-optifine-conflict` | OptiFine(+OptiFabric)과 Sodium/Iris/Embeddium 등 동시 사용 |
| 90 | `mixin-error` | Mixin 적용 실패 → `from mod`·mixin config·스택으로 범인 모드 추정 |
| 88 | `glfw-opengl`, `forge-modloading`, `fabric-resolution-failed` | GLFW 65542/65543, Forge/NeoForge `ModLoadingException`, Fabric `Incompatible mods found` |
| 86 | `world-corruption`, `gpu-memory`, `native-crash` | 청크/NBT/Region 손상, `OutOfVideoMemory`, `hs_err`/`EXCEPTION_ACCESS_VIOLATION` |
| 85 | `shader-compile`, `exit-code-memory` | 쉐이더 컴파일 실패, 종료 코드 `-805306369` |
| 84 | `exit-code-native` | 종료 코드 `-1073741819` / `-1073740791` |
| 82 | `ticking-entity` | `Ticking entity` / `Ticking block entity` → 개체·블록 id, 좌표, `/tp`·`/kill` 명령 |
| 80 | `class-missing`, `class-incompatible`, `initializer-error`, `invalid-mod-file` | `NoClassDefFoundError`, `NoSuchMethodError`, `ExceptionInInitializerError`, 잘못된 모드 파일 |
| 60 | `exit-code` | 종료 코드 1/255/-1/0/기타 → 단계별 확인 순서 |
| 50 / 40 / 10 | `generic-exception`, `suspect-fallback`, `unknown` | 분류 못 한 예외, 예외 없는 의심 모드, 빈 입력 |

### 마스킹 범위

| 종류 | 예시 → 결과 | 자리표시자 |
|---|---|---|
| Windows 사용자 폴더 | `C:\Users\홍길동\...` → `C:\Users\[사용자]\...` | `[사용자]` |
| macOS / Linux 홈 | `/Users/honggildong/...`, `/home/ubuntu/...` | `[사용자]` |
| 한글 경로 | `D:\학교\마크\mods\x.jar` → `D:\[경로]\mods\x.jar` | `[경로]` |
| 계정 이름 인자 | `--username 홍길동`, `Setting user: 홍길동` | `[사용자]` |
| 런처 인스턴스 이름 | `ModrinthApp\profiles\내 모드팩\...` | `[인스턴스]` |
| UUID | `4c1b2a9e-...`, `--uuid <uuid>` | `[UUID]` |
| 세션 토큰 | `--accessToken`, `--session`, `--clientId`, `--xuid`, `token=...`, `Bearer ...`, JWT | `[토큰]` |
| 서버 주소 | `mc.example.kr/203.0.113.10:25565`, `Connecting to mc.example.kr` | `[서버주소]` |
| IPv4 | `203.0.113.10`, `192.168.0.1`, `127.0.0.1` | `[IP]` |

- 버전 문자열(`1.21.4`, `fabricloader-0.16.9`, `Java 17.0.9`, 4자리 버전 `26.3.0.76` · `15.2.0.27`)은 그대로 둡니다.
- 사설·루프백·링크로컬·CGNAT·멀티캐스트 대역은 문맥과 무관하게 항상 가리고, 그 밖의 4자리 숫자는
  버전 문맥이거나 `major.minor.0.build` 모양일 때만 버전으로 남깁니다. 애매하면 가립니다.
- 한계: URL 인코딩된 한글 사용자명, IPv6 일부, 이메일은 마스킹하지 않습니다. 정규식 기반이라 처음 보는 형식은 놓칠 수 있습니다.
- 마스킹은 결과·근거·요약에만 적용하며 입력 상자의 원문은 건드리지 않습니다. 설정은 브라우저 `localStorage`에만 저장됩니다.

## Run

```bash
# 방법 1: 그냥 열기 (파일 하나로 동작)
start index.html           # Windows
open index.html            # macOS
xdg-open index.html        # Linux

# 방법 2: 로컬 서버
python3 -m http.server 8000
# → http://localhost:8000
```

배포 없이 단일 HTML 파일로 쓰고 싶다면 `styles.css`와 `js/*.js`를 `index.html`에 인라인으로 합쳐
한 파일로 만들 수 있습니다. 의존성·빌드 도구·서버는 필요 없습니다.

## Deploy

정적 호스팅이면 어디든 그대로 올라갑니다.

- **GitHub Pages** — `main` 브랜치 루트를 Pages 소스로 설정.
- **Vercel** — 저장소를 연결하거나 폴더를 그대로 배포(`vercel.json`의 보안 헤더 포함).

## Notes

- 오류 분류·해결법은 규칙 기반이며 원인을 100% 단정하지 않습니다(확실도 %로 표시).
- 로그 형식은 로더·버전마다 조금씩 다릅니다. 처음 보는 예외 문구는 `generic-exception`/`unknown`으로 떨어질 수 있습니다.
- 클립보드 API는 보안 컨텍스트(https/localhost)에서만 동작하며, `file://`에서는 `execCommand('copy')` 폴백을 씁니다.
- UI·진단·가이드·FAQ 문구는 합니다/습니다체로 통일되어 있습니다.

## License

[MIT License](./LICENSE) © 2026 hojobul
