# 실시간 게임 서버

## Decisions

- 멀티플레이 실시간 통신은 Cloudflare Workers 위의 Durable Objects가 맡는다. 공용 방 하나를 Durable Object 인스턴스 하나가 맡고, 클라이언트는 WebSocket으로 연결한다.
- 화면(Next.js)은 Vercel에 그대로 배포하고, 게임 서버만 Cloudflare에 따로 배포한다.

## Boundaries

- 로그인, 저장 같은 비실시간 기능의 백엔드를 정하는 결정은 아니다.
- 서버가 판의 시간과 결과를 어디까지 정할지(권한 범위)는 각 Spec에서 정한다.

## Why

Vercel 함수는 WebSocket 연결을 계속 열어 둘 수 없어 게임 서버를 돌릴 수 없다. Supabase Realtime Free는 초당 100 메시지이고 클라이언트가 보내는 것과 받는 것을 모두 센다. 20명이 초당 5번만 위치를 보내도 초당 약 2,000건이라 한도를 크게 넘는다. Durable Object는 방 하나를 단일 인스턴스가 맡아 타이머, 대기열, 순위를 한곳에서 정할 수 있어 "공용 방 하나" 구조에 맞는다.

## Reconsider when

- Cloudflare 무료 한도(Workers 요청 수, Durable Object 사용량)를 실제 사용에서 꾸준히 넘을 때
- 방이 여러 개로 바뀌거나 지역별 지연이 문제로 확인될 때

## Still-rejected alternatives

- Supabase Realtime Broadcast — 무료 플랜 초당 100 메시지(송수신 합산)로 20명 실시간 위치 동기화가 불가능하다; 유료 플랜 한도가 20명 × 초당 수 회 팬아웃을 감당할 때 다시 본다.
- Vercel 서버리스에서 WebSocket 서버 운영 — 상시 연결을 유지할 수 없다.

## Evidence worth preserving

- Supabase Realtime Free 한도(https://supabase.com/docs/guides/realtime/limits, 2026-12-10 확인): 동시 연결 200, 초당 메시지 100, 메시지는 "클라이언트로 전달되거나 클라이언트가 보낸" WebSocket 메시지로 집계.
