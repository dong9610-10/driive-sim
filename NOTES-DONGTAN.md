# 동탄 드라이브

[donmutti/city](https://github.com/donmutti/city)(룩셈부르크 운전 게임, ISC 라이선스)를 기반으로 동탄 지역으로 바꾼 버전이에요.

## 실행
```bash
npm install
npm run dev
```
브라우저에서 `http://localhost:5199` 를 열면 돼요. (Node 20.19 이상)

## 원본에서 바꾼 점
- `public/data/city.json`: 동탄 반송동~동탄호수공원 OpenStreetMap 데이터 (BBOX `37.160,127.065,37.202,127.115`)
- `public/data/findel.json` 제거: 룩셈부르크 전용 공항 데이터라서 뺐어요.
- `public/data/heightfield.json`: 동탄의 USGS SRTM 고도를 Mapzen Terrain Tiles에서 받아 약 80m 격자로 바꾸고 가장자리까지 평활화했어요 (`node tools/fetch-dongtan-terrain.mjs`). 지도 바깥으로 1km 더 덮어요. 과거 위성 자료를 가공한 근사 지형이라 새 도로와 고가도로의 실제 높이와 다를 수 있어요. 출처: [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), USGS SRTM. 자료 확인: 2026-12-10.
- `src/render/kona.js` + `public/models/kona2026_black.glb`: 플레이어 차를 검정 신형 코나로 교체
  - 모델: Sketchfab의 "2026 Hyundai Kona Limited" (CC BY, 원작자 표시 필요). 차체를 하늘색에서 검정 메탈릭으로, 실제 길이 4.35m로 맞추고 폴리곤을 약 23만 개로 줄였어요.
  - 아직 바퀴가 따로 돌지 않아요 (모델에서 바퀴가 차체와 한 덩어리).
- `tools/fetch-city.mjs`: 기본 범위를 동탄으로 바꿨어요. 다른 범위·서버는 환경변수로 지정해요.
  ```bash
  BBOX="37.160,127.065,37.202,127.115" OVERPASS="https://maps.mail.ru/osm/tools/overpass/api/interpreter" npm run fetch-city
  ```
- 헤드리스 도구의 크롬 경로와 임시 폴더를 Windows·macOS·Linux에 맞췄어요. Windows에서는 도구가 띄운 브라우저 프로세스 트리도 종료해요.
- 화면의 LUXEMBOURG 표시를 DONGTAN으로
- 건물 외관을 한국식으로 (`src/render/scene.js`의 `buildBuildings`)
  - 높이 20m 이상은 아파트: 미색 벽, 세대 사이 벽기둥, 발코니 난간 띠와 통창, 1층 화강석 저층부와 공동현관(막힌 벽으로 보이게. 충돌 footprint와 맞추려고), 꼭대기 색 띠. 밤에는 세대 단위로 불이 켜져요.
  - 20m 미만은 상가·저층: 타일·벽돌 톤 벽, 가로로 긴 창, 원색 간판.
  - OSM 건물에 용도 태그가 없어서 높이로만 나눠요. 동탄 건물 높이는 10m 미만(1,280동)과 40m 이상(650동)으로 확실히 갈려요.
- 빈 도로변을 채우던 유럽식 타운하우스를 껐어요 (`TOWNHOUSE_FILL = false`). 가짜 집이 1만 채 넘게 생겨서 헤드리스 기준 부팅이 379초 걸렸는데, 끈 뒤 24초가 됐어요.

## 남은 할 일
- 아파트 외관 다듬기: 동 번호·브랜드 로고, 창 없는 측벽, 타워형 아파트 구분
- 신호등 추가: 자동 후보 72곳을 켜서 총 93개 교차로에 방향별 신호등 330개가 표시돼요. 기둥은 차도에서 1.91m 이상 떨어지고 기존 소품을 피하며 충돌체로 등록돼요(차도 위 0, 겹침 0). 분리 차로 교차로는 직접 운전해 확인해야 해요. 현재 `city.json`에는 교량·터널·layer 태그가 없어 입체교차를 확실히 구별할 수 없어요.
- 동탄 지형을 직접 운전해 확인하고 고가도로·교량 높이를 보완하기 (현재 자료는 평활화한 위성 고도)
- 물 수평화용 OSM 피처 88개와 검사를 통과한 지형 패치 30개를 준비했어요. `node tools/fetch-city.mjs --water-only`로 물 데이터만 받고 `node tools/bake-water-terrain.mjs`로 다시 만들 수 있어요. 물 데이터 출처는 OpenStreetMap 기여자예요. 이제 게임에 연결됐어요(`src/render/water.js`): 패치 30곳은 수위에 평평하게, 하천·패치 밖 영역은 지형을 따라, 물길 선은 종류별 폭의 띠로 그려요. 지면·도로 메시는 패치 범위에서 세분해 `groundHeight`와의 차가 0.10m 이하예요(실측 최대 0.08m). 동탄호수공원(relation/11515569)은 패치에서 빠져 아직 지형을 따라 기울어져 있어요.
- 성능: 최소 30fps가 목표예요. 크롬이 기본으로 쓰는 내장 Intel UHD에서는 약 9fps, RTX 5060에서는 약 47fps(주행, 2312×1100)였어요. 내장 GPU 병목은 해상도가 아니라 도형 양(그림자 패스 포함 약 700만 삼각형, 약 500 드로콜)이에요. Windows 그래픽 설정에서 크롬을 고성능 GPU로 지정하면 30fps를 넘겨요.
- 룩셈부르크 위치에 박혀 있던 이스터에그(스파이더맨, 공룡 등) 정리
- 코나 바퀴 분리 (돌고 조향되게)
- `README.md`, `BACKLOG.md`는 원본(룩셈부르크) 내용 그대로예요
- `.claude/skills/clip`의 크롬 경로는 별도 확인이 필요해요

## AI 작업 지침
`CLAUDE.md`(클로드코드)와 `AGENTS.md`(코덱스)에 같은 내용으로 정리돼 있어요.
