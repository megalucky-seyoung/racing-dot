import { expect, test } from "@playwright/test";

test("주소를 열면 이름 입력 없이 공용 방 화면이 열린다", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle("로드스터-분노의질주");
  await expect(page.getByTestId("game")).toBeVisible();
});
