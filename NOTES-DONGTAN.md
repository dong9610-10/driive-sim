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
- `public/data/heightfield.json`, `findel.json` 제거: 룩셈부르크 전용 지형·공항 데이터라서 뺐어요. 그래서 지금은 땅이 평평해요.
- `src/render/kona.js` + `public/models/kona_black.glb`: 플레이어 차를 검정 코나로 교체
  - 모델: Sketchfab의 2019 Hyundai Kona EV (CC BY, 원작자 표시 필요). 검정 도색, 단위를 m로 변환.
  - 아직 바퀴가 따로 돌지 않아요 (모델에서 바퀴가 차체와 한 덩어리).
- `tools/fetch-city.mjs`: 기본 범위를 동탄으로 바꿨어요. 다른 범위·서버는 환경변수로 지정해요.
  ```bash
  BBOX="37.160,127.065,37.202,127.115" OVERPASS="https://maps.mail.ru/osm/tools/overpass/api/interpreter" npm run fetch-city
  ```
- 화면의 LUXEMBOURG 표시를 DONGTAN으로

## 남은 할 일
- 건물 외관을 한국 아파트 스타일로 (지금은 유럽식 주택)
- 신호등 추가 (OSM에 동탄 신호등이 40개뿐)
- 동탄 지형(고도) 넣기
- 룩셈부르크 위치에 박혀 있던 이스터에그(스파이더맨, 공룡 등) 정리
- 신형 코나 모델로 교체, 바퀴 분리
- `CLAUDE.md`, `README.md`는 원본(룩셈부르크) 내용 그대로예요
