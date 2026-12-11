"""Four-browser finish and rematch against a prepared server."""

import os
import unittest


@unittest.skipUnless(os.environ.get("BBR_TEST_URL"), "set BBR_TEST_URL to a prepared room service")
class FullRaceTests(unittest.TestCase):
    def test_four_drivers_finish_and_rematch(self):
        from playwright.sync_api import expect, sync_playwright

        base = os.environ["BBR_TEST_URL"].rstrip("/")
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=os.environ.get("BBR_TEST_CHROMIUM"),
                args=["--use-angle=swiftshader", "--enable-webgl"],
            )
            try:
                pages = [
                    browser.new_page(viewport={"width": 320, "height": 240},
                                     has_touch=i == 3, is_mobile=i == 3)
                    for i in range(4)
                ]
                errors = []
                for page in pages:
                    page.on("pageerror", lambda error: errors.append(str(error)))
                host = pages[0]
                host.goto(base + "/circuit/new?vehicle=Euro&course=BeachB")
                host.select_option("#engine-stage", value="4")
                host.select_option("#handling-stage", value="4")
                host.get_by_label("Seats").select_option(label="4")
                host.locator("#name").fill("Host")
                host.locator("#join").click()
                expect(host.locator("#start")).to_be_visible()
                code = host.locator("body").get_attribute("data-room")
                names = ["Host"]
                for i, guest in enumerate(pages[1:], 1):
                    guest.goto(base)
                    guest.locator("#code").fill(code)
                    guest.get_by_role("button", name="Join room").click()
                    names.append(f"Driver {i}")
                    guest.locator("#name").fill(names[-1])
                    guest.select_option("#body", value=str(i + 1))
                    guest.locator("#join").click()
                    expect(host.locator("#status")).to_contain_text(names[-1])
                host.locator("#start").click()
                for page in pages:
                    expect(page.locator("#panel")).to_be_hidden()
                for page in pages[:3]:
                    page.keyboard.down("ArrowUp")
                mobile = pages[3]
                gas = mobile.locator('[data-key="ArrowUp"]')
                expect(gas).to_be_visible()
                box = gas.bounding_box()
                touch = mobile.context.new_cdp_session(mobile)
                touch.send("Input.dispatchTouchEvent", {
                    "type": "touchStart",
                    "touchPoints": [{"x": box["x"] + box["width"] / 2, "y": box["y"] + box["height"] / 2}],
                })
                rows = host.locator("#finish-times li")
                expect(rows).to_have_count(4, timeout=180000)
                scores = rows.all_text_contents()
                self.assertCountEqual([score.split(" (")[0] for score in scores], names)
                for page in pages:
                    expect(page.locator("#finish-times li")).to_have_text(scores)
                for page in pages[:3]:
                    page.keyboard.up("ArrowUp")
                touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
                host.get_by_role("button", name="Race again").click()
                for page in pages:
                    expect(page.locator("#panel")).to_be_hidden()
                    expect(page.locator("#hud")).to_contain_text("Lap 1/1", timeout=15000)
                self.assertEqual(errors, [])
            finally:
                browser.close()
