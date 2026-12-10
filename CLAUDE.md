# 동탄 드라이브 — 작업 노트

> 이 파일과 `AGENTS.md`(Codex용)는 내용이 같아야 한다. 한쪽을 고치면 다른 쪽도 똑같이 고친다.

실제 동탄(경기도 화성시) 반송동~동탄호수공원 구간을 OpenStreetMap 데이터로 만든 브라우저용 GTA 스타일 운전 게임이다. 플레이어는 검정 2026 신형 코나를 운전한다. Three.js 렌더러, Vite 개발 서버, 백엔드 없음.

[donmutti/city](https://github.com/donmutti/city)(룩셈부르크 운전 게임, ISC)를 포크해서 지역만 바꾼 상태다. **코드 대부분은 아직 룩셈부르크 기준으로 쓰여 있다.** 주석·이름·장식물에 룩셈부르크 흔적이 남아 있어도 이상한 게 아니다. 목표는 그걸 하나씩 동탄에 맞게 바꾸는 것이다.

- 사용자는 개인용으로 만든다. 답변과 설명은 **한국어**로 한다.
- 바꾼 내역과 남은 할 일 목록은 `NOTES-DONGTAN.md`에 있다. 큰 작업을 끝내면 그 파일도 갱신한다.
- `README.md`, `BACKLOG.md`는 원작자의 룩셈부르크 문서 그대로다. 참고만 한다.
- `INTERFACES.md`는 렌더러와 시뮬레이션 사이의 계약이다. 지역과 상관없이 유효하므로 `src/` 구조를 건드리기 전에 읽는다.

## 실행

```bash
npm install          # 처음 한 번
npm run dev          # http://localhost:5199
npm run build        # dist/ 로 빌드
```

포트는 **5199**다. 조작: WASD/방향키 주행, Space 핸드브레이크, C 카메라(추적↔위에서), M 전체 지도, R 복구, P 일시정지, F3 디버그 정보.
디버그 훅: `window.game`(car, world, police, traffic 등), `window.__forceHours = <0..24>`로 시간 고정.

## 구조

- `src/main.js`: 진입점과 프레임 루프. 시계, 입력, 차, 카메라를 가진다. 플레이어 차는 여기서 `makeCar()`로 만든 뒤 `dressWithModel()`로 코나 모델을 입힌다.
- `src/world/model.js`: `buildWorld(city)`가 `public/data/city.json`(OSM 원본)을 도로 그래프·건물·장애물 그리드로 바꾼다. **순수 함수, Three.js 없음.** 도로 폭 표는 `ROAD_KINDS`.
- `src/world/terrain.js`: 높이맵(지형). 렌더러와 물리가 같이 쓴다. 동탄 위성 고도를 평활화한 약 80m 격자이므로 실제 도로·고가도로 높이와 차이가 있을 수 있다.
- `src/render/scene.js`: 렌더러. 건물은 병합된 지오메트리 하나에 절차적 외관 셰이더를 쓴다. 높이 20m 이상은 한국 아파트(미색 벽·발코니 띠·화강석 저층부·꼭대기 색 띠), 그 미만은 상가·저층(타일 벽·간판) 외관이다. OSM 건물에 용도 태그가 없어서 높이로만 나눈다. 도로·인도는 병합, 나무·가로등·소품은 InstancedMesh.
- `src/render/kona.js`: glTF 모델을 플레이어 차 "리그"에 입힌다. 원래 절차적 차의 메시만 숨기고 라이트·바퀴 피벗(`wheelFL/FR/RL/RR`)·userData는 그대로 둔다. 그래서 시뮬레이션 코드는 손댈 필요가 없다.
- `src/render/*.js`: `car.js`(NPC·경찰 차량), `decor.js`, `townhouse.js`, `streetprops.js`, `parks.js`, `airport.js`, `critters.js`, `eastereggs.js`.
- `src/game/*.js`: 시뮬레이션. `car.js` 물리, `camera.js`, `traffic.js`, `pedestrians.js`, `police.js`, `signals.js`, `minimap.js`, `bigmap.js`, `hud.js`, `audio.js`.

### 좌표 규칙 (모든 파일 공통)
지도는 XY이고 +Y가 북쪽이다. Three.js 바닥은 XZ다.
```
three.x = map.x     three.z = -map.y
```
지도 점 `[mx, my]`는 월드 `(mx, y, -my)`에 놓인다. 이걸 틀리면 전부 뒤집히거나 뜬다.

### 플레이어 차 모델
- 파일: `public/models/kona2026_black.glb`. Sketchfab "2026 Hyundai Kona Limited"(CC BY)를 차체 검정 메탈릭, 길이 4.35m(미터 단위), 약 23만 폴리곤으로 정리한 것이다.
- 모델 앞쪽이 +Z를 향한다. 시뮬레이션의 차 앞쪽도 +Z(`noseZ`)다.
- **바퀴가 차체와 한 덩어리라 돌지도, 조향되지도 않는다.** 바퀴를 분리하면 각각 `wheelFL/FR/RL/RR` 피벗 아래에 붙이면 된다. 회전은 `src/game/carvisual.js`가 피벗에 이미 적용한다.

## 데이터

모든 게임 데이터는 `public/data/`에 커밋돼 있고, 게임 실행 중에는 네트워크를 쓰지 않는다.
- `tools/fetch-city.mjs`: Overpass로 `city.json`을 받는다. 기본 범위는 동탄 `37.160,127.065,37.202,127.115`(남,서,북,동)다. 다른 범위나 서버는 환경변수로 지정한다.
  ```bash
  BBOX="37.160,127.065,37.202,127.115" OVERPASS="https://maps.mail.ru/osm/tools/overpass/api/interpreter" npm run fetch-city
  ```
  기본 서버 `overpass-api.de`가 시간 초과되면 위 미러를 쓴다. 공용 API이므로 짧은 간격으로 반복 호출하지 않는다.
- 동탄 OSM 현황(받은 시점 기준): 도로 1,366, 건물 2,000(아파트 774, 그중 84%는 `building:levels` 있음), 신호등 40, 횡단보도 935. **신호등이 실제보다 훨씬 적다.**
- 건물 높이: `height` 태그를 우선 쓰고, 없으면 `building:levels × 3.2m`, 둘 다 없으면 3층으로 친다(룩셈부르크 기준 기본값이다. 동탄 아파트에는 맞지 않는다).
- `heightfield.json`은 `node tools/fetch-dongtan-terrain.mjs`로 만든 동탄 지형이다. USGS SRTM을 Mapzen Terrain Tiles에서 받아 평활화한 근사치다. `findel.json`은 룩셈부르크 공항이라 뺐다. `fetch-terrain.mjs`, `bake-terrain.py`는 룩셈부르크 LiDAR용이다.

## 아직 룩셈부르크 그대로인 것 (함정)

- `src/render/decor.js`, `eastereggs.js`: 룩셈부르크의 특정 좌표에 랜드마크(성당, 동상 등)와 이스터에그(스파이더맨, 공룡 등)를 놓는다. 동탄 좌표계에서는 엉뚱한 곳에 생긴다.
- `src/render/townhouse.js`: 빈 도로변을 유럽식 타운하우스로 채우는 기능이다. 동탄에서는 가짜 집이 1만 채 넘게 생기고 부팅이 몇 분씩 걸려서 `scene.js`의 `TOWNHOUSE_FILL = false`로 꺼 두었다. 켜지 않는다.
- `tools/`의 헤드리스 도구는 Windows·macOS·Linux에서 크롬 경로를 찾는다. `.claude/skills/clip`에는 여전히 macOS용 경로가 있을 수 있다.
- 코드 주석 곳곳의 룩셈부르크 지명: 동작에는 영향이 없다.

## 변경 확인하기

코드를 읽는 것만으로는 확인이 안 된다. 실제로 띄워서 화면이나 숫자로 확인한다.
- `npm run dev`로 띄우고 브라우저에서 운전해 본다. 로딩 바가 사라질 때까지 기다린다(일반 PC 기준 약 10초).
- 콘솔 에러를 본다. `findel.json`의 404는 의도된 것이라 무시한다.
- 레이아웃 문제는 C(위에서 보기)나 M(전체 지도)으로 본다. 차 안에서는 배치가 안 보인다.
- 헤드리스 도구(`npm run smoke` 등)는 종료할 때 자기가 띄운 크롬을 죽인다. 그 처리를 지우지 않는다. 기본 경로에 브라우저가 없으면 `CHROME` 환경변수로 실행 파일을 지정한다.

## 역할 분담 (클로드코드 + 코덱스)

사용자는 두 에이전트를 같이 쓴다. 충돌을 막으려고 담당 폴더를 나눴다. **자기 담당이 아닌 폴더의 파일은 사용자가 명시적으로 시키지 않는 한 고치지 않는다.**

| | 클로드코드 = 그래픽 담당 | 코덱스 = 시스템·검증 담당 |
|---|---|---|
| 담당 폴더 | `src/render/`, `public/models/` | `src/game/`, `src/world/`, `tools/`, `public/data/` |
| 주로 하는 일 | 눈에 보이는 것: 차 모델, 건물 외관, 조명, 장식물, 큰 기능 설계 | 움직임과 규칙: 교통, 신호, 물리, 지형·지도 데이터, 테스트 도구 |
| 리뷰 | 코덱스가 만든 커밋을 리뷰 | 클로드코드가 만든 커밋을 리뷰 |

- **공용 파일**(`src/main.js`, `index.html`, `package.json`, `vite.config.js`, `INTERFACES.md`, 이 파일과 `AGENTS.md`, `NOTES-DONGTAN.md`)은 한 번에 한쪽만 고친다. 고치기 전에 `git status`와 `git log -3`으로 다른 쪽이 작업 중인지 확인한다.
- 담당 밖의 파일을 꼭 바꿔야 하는 작업이면, 바로 고치지 말고 어떤 파일을 왜 바꿔야 하는지 사용자에게 먼저 말한다.
- **리뷰를 요청받으면 코드를 고치지 않는다.** 문제점(버그, 성능, 좌표 규칙 위반, `INTERFACES.md` 계약 위반)을 파일:줄과 함께 목록으로만 보고한다.
- 작업 한 사이클: 담당 에이전트가 구현하고 커밋 → 다른 에이전트가 리뷰 → 담당 에이전트가 수정 → 사용자가 직접 운전해 보고 push.

### 첫 작업 배정
- 클로드코드: ① 코나 바퀴 분리(`wheelFL/FR/RL/RR` 피벗에 붙여 회전·조향되게) ② 건물을 한국 아파트 외관으로 ③ 룩셈부르크 랜드마크·이스터에그 정리
- 코덱스: ① `tools/`의 크롬 경로를 윈도우에서도 찾게 수정(`npm run smoke` 동작) ② 신호등 보강(큰 교차로에 자동 배치) ③ 동탄 지형(고도) 데이터 넣기

## 작업 방식

- 작업 단위마다 커밋한다. 커밋 메시지는 한국어로 짧게 쓴다.
- 큰 파일(모델, `city.json`)을 바꿀 때는 왜 바꿨는지 `NOTES-DONGTAN.md`에 남긴다.
