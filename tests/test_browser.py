"""Opt-in release checks for multiple independent browser contexts."""

import json
import os
import socket
import subprocess
import sys
import time
from contextlib import ExitStack
from ipaddress import ip_address
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

import pytest

from choir_sync.song_library import load_library


@pytest.fixture
def browser_server(tmp_path):
    songs, _ = load_library()
    score = {**songs["first-light"], "id": "second-song", "title": "Second song"}
    (tmp_path / "second.json").write_text(json.dumps(score), encoding="utf-8")
    host = os.getenv("CHOIRSYNC_TEST_HOST", "127.0.0.1")
    with socket.socket() as reserve:
        reserve.bind((host, 0))
        port = reserve.getsockname()[1]
    address = f"http://{host}:{port}"
    with subprocess.Popen(
        [
            sys.executable,
            "-m",
            "choir_sync",
            "serve",
            "--host",
            host,
            "--port",
            str(port),
            "--songs-dir",
            str(tmp_path),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as server:
        try:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and server.poll() is None:
                try:
                    with urlopen(f"{address}/api/songs", timeout=0.25) as response:
                        if response.status == 200:
                            break
                except URLError:
                    time.sleep(0.05)
            else:
                pytest.fail("The ChoirSync test server did not start")
            yield address
        finally:
            if server.poll() is None:
                server.terminate()
                server.wait(timeout=5)


@pytest.mark.skipif(
    os.getenv("CHOIRSYNC_BROWSER_TEST") != "1", reason="opt-in browser checks"
)
def test_rehearsal_release_workflow(browser_server):
    from playwright.sync_api import expect, sync_playwright

    engine = os.getenv("CHOIRSYNC_BROWSER", "chromium")
    external = []

    def local_only(route):
        if route.request.url.startswith(f"{browser_server}/"):
            route.continue_()
        else:
            external.append(route.request.url)
            route.abort()

    with sync_playwright() as playwright, ExitStack() as stack:
        channel = engine if engine in {"chrome", "msedge"} else None
        browser_type = getattr(playwright, "chromium" if channel else engine)

        def new_player(address=browser_server):
            browser = browser_type.launch(channel=channel)
            stack.callback(browser.close)
            context = browser.new_context(
                viewport={"width": 390, "height": 844}, has_touch=True
            )
            context.route("**/*", local_only)
            context.add_init_script("""{
              const RealSocket = window.WebSocket;
              window.choirTestSockets = [];
              window.WebSocket = class extends RealSocket {
                constructor(...args) {
                  super(...args);
                  if (String(args[0]).endsWith('/ws/rehearsal')) window.choirTestSockets.push(this);
                }
              };
              const original = AudioContext.prototype.createOscillator;
              window.choirTestOnsets = [];
              AudioContext.prototype.createOscillator = function () {
                const note = original.call(this);
                const start = note.start.bind(note);
                note.start = (at) => {
                  window.choirTestOnsets.push(at - this.currentTime);
                  return start(at);
                };
                return note;
              };
            }""")
            page = context.new_page()
            page.goto(address)
            expect(page.locator("#mixer")).to_be_enabled()
            assert page.evaluate("document.visibilityState") == "visible"
            # Keep the test silent without changing the host's volume or mute state.
            page.locator("#master").evaluate(
                "node => { node.value = 0; node.dispatchEvent(new Event('input')); }"
            )
            return page

        def join(page, name, code):
            page.get_by_label("Twoje imię").fill(name)
            page.get_by_label("Kod próby").fill(code)
            page.get_by_role("button", name="Dołącz", exact=True).click()
            expect(page.locator("#session-summary")).to_contain_text(code)

        def ready(page):
            page.get_by_role("button", name="Włącz dźwięk").click()
            page.get_by_label("Gotowość do próby").check(timeout=8000)

        leader = new_player()
        print(f"Browser under test: {engine} {leader.context.browser.version}")
        leader.set_viewport_size({"width": 320, "height": 800})
        leader.keyboard.press("Tab")
        assert leader.evaluate(
            "document.activeElement.matches('a, button, input, select')"
        )
        assert leader.evaluate(
            "document.documentElement.scrollWidth <= window.innerWidth"
        )
        leader.get_by_role("link", name="Połącz inne urządzenie").click()
        expect(
            leader.get_by_role("heading", name="Połącz inne urządzenie")
        ).to_be_visible()
        if ip_address(urlsplit(browser_server).hostname).is_loopback:
            expect(leader.locator("#status")).to_contain_text(
                "Brak adresu dla telefonu"
            )
        else:
            expect(leader.locator("#join-url")).to_have_attribute(
                "href", f"{browser_server}/"
            )
            leader.wait_for_function("document.querySelector('#qr').naturalWidth > 0")
            assert not leader.evaluate("window.isSecureContext")
        leader.get_by_role("link", name="Wróć do odtwarzacza").click()
        expect(leader.locator("#mixer")).to_be_enabled()
        leader.locator("#master").evaluate(
            "node => { node.value = 0; node.dispatchEvent(new Event('input')); }"
        )
        leader.get_by_label("Twoje imię").fill("Leader")
        leader.get_by_role("button", name="Utwórz próbę").click()
        expect(leader.locator("#session-summary")).to_contain_text("Prowadzisz próbę")
        code = leader.locator("#session-summary").inner_text().split()[-1]

        invitation = f"{browser_server}/?join={code}"
        leader.get_by_text("Zaproś kodem QR", exact=True).click()
        if ip_address(urlsplit(browser_server).hostname).is_loopback:
            expect(leader.locator("#invite-status")).to_contain_text(
                "Brak adresu dla telefonu"
            )
        else:
            expect(leader.locator("#invite-url")).to_have_attribute("href", invitation)
            leader.wait_for_function(
                "document.querySelector('#invite-qr').naturalWidth > 0"
            )
        singer = new_player(invitation)
        expect(singer.get_by_label("Kod próby")).to_have_value(code)
        assert singer.evaluate("choirTestSockets.length === 0")
        singer.get_by_label("Twoje imię").fill("Wired singer")
        singer.get_by_role("button", name="Dołącz", exact=True).click()
        expect(singer.locator("#session-summary")).to_contain_text(code)
        expect(singer.locator("#session-invite")).to_be_hidden()
        singer.get_by_label("Brzmienie").select_option("sine")
        expect(leader.get_by_label("Brzmienie")).to_have_value("soft")
        ready(leader)
        ready(singer)
        expect(leader.locator("#session-roster")).to_contain_text(
            "Wired singer · gotowość zgłoszona"
        )
        leader.locator("#volume-alto").evaluate(
            "node => { node.value = 13; node.dispatchEvent(new Event('input')); }"
        )
        expect(singer.locator("#volume-alto")).to_have_value("100")

        leader.get_by_label("Zakres", exact=True).select_option("section:answer")
        leader.get_by_label("Tempo (BPM)").fill("160")
        leader.get_by_label("Tempo (BPM)").press("Tab")
        leader.get_by_label("Zapętl zakres").check()
        expect(singer.get_by_label("Tempo (BPM)")).to_have_value("160")
        expect(singer.get_by_label("Zapętl zakres")).to_be_checked()
        leader.get_by_role("button", name="Odtwórz", exact=True).click()
        for page in [leader, singer]:
            page.wait_for_function("choirTestOnsets.some(lead => lead >= 0.06)")

        late = new_player()
        join(late, "Late singer", code)
        expect(late.locator("#play")).to_have_text("Wstrzymaj")
        ready(late)
        late.wait_for_function("choirTestOnsets.length > 0")
        expect(late.locator("#play")).to_be_disabled()
        late.evaluate("""() => {
          const member = JSON.parse(sessionStorage.getItem('choirsync.rehearsal.membership'));
          choirTestSockets.at(-1).send(JSON.stringify({type: 'request_stop', participant_token: member.participant_token}));
        }""")
        expect(late.locator("#session-status")).to_contain_text("Tylko prowadzący")
        expect(leader.locator("#play")).to_have_text("Wstrzymaj")

        singer.evaluate("""() => {
          const status = document.querySelector('#session-status');
          window.choirSawReconnect = false;
          new MutationObserver(() => {
            window.choirSawReconnect ||= status.textContent.includes('ponowne dołączanie');
          }).observe(status, {childList:true, characterData:true, subtree:true});
          choirTestSockets.at(-1).close(4003, 'release check');
        }""")
        singer.wait_for_function("choirSawReconnect", timeout=5000)
        singer.wait_for_function("choirTestSockets.length === 2")
        expect(singer.locator("#session-status")).to_be_empty(timeout=8000)
        expect(singer.locator("#session-summary")).to_contain_text(code)
        expect(singer.get_by_label("Gotowość do próby")).to_be_enabled(timeout=8000)
        singer.get_by_label("Podążaj za prowadzącym").uncheck()
        expect(singer.locator("#play")).to_be_enabled()
        expect(leader.locator("#play")).to_have_text("Wstrzymaj")
        with singer.expect_response("**/api/songs/second-song"):
            singer.get_by_label("Utwór", exact=True).select_option("second-song")
        expect(singer.locator("#mixer")).to_be_enabled()
        expect(singer.get_by_label("Brzmienie")).to_have_value("sine")
        singer.reload()
        expect(singer.get_by_label("Brzmienie")).to_have_value("sine")
        expect(singer.locator("#session-summary")).to_contain_text(code)
        unknown_code = "ABCD2345" if code != "ABCD2345" else "ABCD2346"
        singer.goto(f"{browser_server}/?join={unknown_code}")
        expect(singer.locator("#session-summary")).to_contain_text(code)
        singer.get_by_role("button", name="Opuść próbę").click()
        expect(singer.get_by_label("Kod próby")).to_have_value(unknown_code)
        singer.get_by_label("Twoje imię").fill("Wired singer")
        singer.get_by_role("button", name="Dołącz", exact=True).click()
        expect(singer.locator("#session-status")).to_contain_text(
            "Nie znaleziono próby"
        )
        assert not external
