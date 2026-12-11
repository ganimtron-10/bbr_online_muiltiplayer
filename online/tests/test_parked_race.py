"""Browser regression for an asset-prepared room service."""

import os
import unittest


@unittest.skipUnless(os.environ.get("BBR_TEST_URL"), "set BBR_TEST_URL to a prepared room service")
class ParkedRaceTests(unittest.TestCase):
    def test_parked_clients_redraw_for_abilities_and_peer_movement(self):
        from playwright.sync_api import sync_playwright

        base = os.environ["BBR_TEST_URL"].rstrip("/")
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(
                executable_path=os.environ.get("BBR_TEST_CHROMIUM"),
                args=["--use-angle=swiftshader", "--enable-webgl"],
            )
            try:
                host, guest = [browser.new_page(viewport={"width": 480, "height": 320}) for _ in range(2)]
                errors = []
                for page in (host, guest):
                    page.on("pageerror", lambda error: errors.append(str(error)))
                host.goto(base + "/circuit/new")
                host.select_option("#driver", "Skeleton")
                host.locator("#join").click()
                host.locator("#start").wait_for()
                code = host.locator("body").get_attribute("data-room")
                guest.goto(base + "/circuit/room/" + code)
                guest.locator("#join").click()
                host.wait_for_function("document.querySelector('#status').textContent.includes('Player')")
                for page in (host, guest):
                    page.evaluate("""async () => {
                      const T = await import('/static/local-game/three.module.min.js');
                      const cameraUpdate = T.PerspectiveCamera.prototype.updateMatrixWorld;
                      T.PerspectiveCamera.prototype.updateMatrixWorld = function (...args) {
                        const result = cameraUpdate.apply(this, args);
                        const matrix = this.matrixWorld.elements;
                        window.cameraHeading = Math.atan2(matrix[9], matrix[8]);
                        return result;
                      };
                      const update = T.Scene.prototype.updateMatrixWorld;
                      window.drawCount = 0;
                      window.lastDrawTime = performance.now();
                      T.Scene.prototype.updateMatrixWorld = function (...args) {
                        window.drawCount++;
                        window.lastDrawTime = performance.now();
                        return update.apply(this, args);
                      };
                    }""")
                host.locator("#start").click()
                for page in (host, guest):
                    page.wait_for_function("document.querySelector('#hud').textContent.includes('km/h')")
                    page.wait_for_function("drawCount > 0 && performance.now() - lastDrawTime > 1000")
                parked = [page.evaluate("drawCount") for page in (host, guest)]
                host.wait_for_timeout(1000)
                self.assertEqual([page.evaluate("drawCount") for page in (host, guest)], parked)
                forward = host.evaluate("cameraHeading")
                host.keyboard.down("c")
                host.wait_for_function("a => Math.cos(cameraHeading - a) < -0.999", arg=forward)
                host.keyboard.up("c")
                host.wait_for_function("a => Math.cos(cameraHeading - a) > 0.999", arg=forward)
                self.assertEqual(guest.evaluate("drawCount"), parked[1])
                parked[0] = host.evaluate("drawCount")
                host.locator("#ghost").click()
                for page, count in zip((host, guest), parked):
                    page.wait_for_function("count => drawCount > count", arg=count)
                moving = [page.evaluate("drawCount") for page in (host, guest)]
                guest.keyboard.down("ArrowUp")
                guest.wait_for_function("parseInt(document.querySelector('#hud').textContent.split(' · ')[1]) > 25")
                for page, count in zip((host, guest), moving):
                    page.wait_for_function("count => drawCount > count + 2", arg=count)
                self.assertEqual(errors, [])
            finally:
                browser.close()
