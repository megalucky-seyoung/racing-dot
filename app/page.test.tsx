import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import Home from "@/app/page";

test("게임 서버 주소가 설정되지 않으면 화면이 그 사실과 넣을 환경 변수 이름을 알려준다", () => {
  render(<Home />);

  expect(screen.getByText("게임 서버 주소가 설정되지 않았어요")).toBeInTheDocument();
  expect(screen.getByText(/NEXT_PUBLIC_GAME_SERVER_URL/)).toBeInTheDocument();
});
