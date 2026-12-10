import { GameView } from "@/components/game/game-view";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** WebSocket address of the game server (Cloudflare Worker), e.g. wss://<worker>.workers.dev/room */
const serverUrl = process.env.NEXT_PUBLIC_GAME_SERVER_URL ?? (process.env.NODE_ENV === "development" ? "ws://127.0.0.1:8787/room" : "");

export default function Home() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-3 bg-background px-4 py-6 text-foreground">
      <h1 className="sr-only">로드스터-분노의질주</h1>
      <div className="w-full max-w-[1100px]">
        {serverUrl ? (
          <GameView serverUrl={serverUrl} />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>게임 서버 주소가 설정되지 않았어요</CardTitle>
              <CardDescription>NEXT_PUBLIC_GAME_SERVER_URL 환경 변수에 게임 서버 WebSocket 주소를 넣은 뒤 다시 배포해 주세요.</CardDescription>
            </CardHeader>
          </Card>
        )}
      </div>
    </main>
  );
}
