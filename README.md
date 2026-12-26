# Bellorn Chronicles Launcher

벨로른 연대기 전용 Electron 접속기입니다. 이 폴더가 독립 저장소의 루트입니다. Node.js 24 이상을 권장합니다.

## 실행과 검증

```sh
npm ci
npm test
npm start
```

Prism Launcher를 설치하고 Prism에서 Microsoft 계정을 추가합니다. Java 21과 Tailscale 연결을 확인합니다. 접속기는 기본적으로 6,144 MB를 할당하고 서버 자동 입장을 사용합니다. 실행 파일과 데이터 폴더는 설정에서 직접 선택할 수 있습니다. 자동 재탐지 결과를 저장하면 수동 지정이 해제됩니다. 인스턴스는 기본 데이터 폴더의 `instances/Bellorn/.minecraft`에 위치합니다. 패치와 복구는 게임을 종료한 상태에서 진행합니다.

기본 채널은 [공식 배포 매니페스트](https://github.com/Choo-Wooo/bellorn-launcher/releases/latest/download/manifest.json)입니다. `BELLORN_MANIFEST_URL`이 설정되어 있으면 고급 설정의 URL보다 우선합니다. 배포 정보는 실행할 모드까지 결정합니다. 신뢰할 수 있는 HTTPS 채널을 사용하세요. 로컬 개발 서버는 루프백 HTTP도 지원합니다.

| 명령 | 범위 |
| --- | --- |
| `npm test` | 모의 HTTP·TCP 서버 및 임시 Prism 데이터로 패처와 연동 테스트 |
| `npm run qa` | 실제 Electron에서 모의 설치와 차분 복구를 진행하고 `../outputs/launcher/app-qa/`에 화면 3장 기록 |
| `node test/pack-stage.js` | 서버 프로젝트의 `../outputs/launcher/pack-build/stage/`가 있을 때 전체 계획과 실제 ZIP 항목 검증 |
| `npm run dist:mac` | macOS에서 arm64 및 x64 앱, DMG, ZIP 생성 |
| `node test/mac-smoke.js` | Apple Silicon에서 빌드된 앱으로 모의 배포 정보 및 서버 상태 요청 확인 |
| `npm run dist:win` | Windows x64 NSIS 설치형 및 무설치형 생성 |

`npm run qa`는 실제 Prism 계정이나 인스턴스를 사용하지 않습니다. 아이콘은 macOS에서 `node build/icons.js`로 다시 생성할 수 있습니다. 테스트와 개발용 도구는 배포 앱에서 제외됩니다.

## 배포

빌드 결과는 `dist/`에 남으며 로컬 빌드 명령은 게시하지 않습니다. GitHub Actions는 `launcher-v<package.json 버전>` 태그 또는 수동 실행에서 두 운영체제를 병렬 빌드합니다. 성공 후 여섯 파일을 같은 릴리스에 올리고 기존 이름은 교체합니다. 팩 매니페스트의 Latest 주소를 보호하기 위해 접속기 릴리스에는 `--latest=false`를 적용합니다.

무서명 배포본은 운영체제에서 경고할 수 있습니다. 배포 전 실제 Windows와 두 종류의 Mac에서 설치, 정품 로그인, 게임 실행과 서버 입장을 확인하세요. 매니페스트의 SHA-512는 파일의 일치 여부를 확인합니다. 채널 자체에 별도의 전자서명은 없습니다.
