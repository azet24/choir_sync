# ChoirSync release verification

## Software results

| Area | Result |
| --- | --- |
| Automated suites | 16 Python tests and 19 JavaScript tests passed. Ruff lint and formatting passed. The browser test is run separately. |
| Windows packages | The `py3-none-any` wheel installed from a local wheelhouse with `--no-index`. `pip check` and all 16 backend tests passed on Python 3.14.6 in a fresh virtual environment and on Python 3.11.9 in the signed Python.org embeddable distribution. [Python 3.11.9 distribution](https://www.python.org/downloads/release/python-3119/) |
| Desktop Chrome 158 and Edge 158 | The three-client Playwright workflow passed in both browsers over the host's private IPv4 address with external page requests blocked. It checked the QR page, keyboard focus and 320 px layout, audio activation, readiness, independent mixes, shared playback and tempo, a singer joining an active loop, rejection of an unauthorized stop, and reconnect. |
| Other environments | Firefox and WebKit could not launch in Playwright on this Windows host because required DLLs were unavailable. Native Linux and macOS installations were not available to test here. |

## Reproduce the checks

From an installed development environment, run the Python suite, Ruff checks, and JavaScript tests. Node is only required for the JavaScript tests.

```powershell
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m ruff format --check .
node --test tests/*.test.mjs
```

The opt-in Playwright test starts its own temporary server and uses a separate browser instance for each rehearsal role. Enable the browser extra in the development environment first. Use an installed Chrome or Edge, or install a managed browser with `python -m playwright install chromium` and set `CHOIRSYNC_BROWSER=chromium`. The test blocks requests outside the local server.

```powershell
.\.venv\Scripts\python.exe -m pip install -e ".[dev,browser]"
$env:CHOIRSYNC_BROWSER_TEST = '1'
$env:CHOIRSYNC_BROWSER = 'chrome'
.\.venv\Scripts\python.exe -m pytest -q -s tests/test_browser.py
```

Set `CHOIRSYNC_TEST_HOST` to the host's LAN IPv4 address to test the QR page and ordinary LAN HTTP. With no override, the test uses loopback and checks the expected absence of a phone QR. For packaging, use the [user guide's wheelhouse procedure](user-guide.md#organizer-setup) to install into a fresh environment with `--no-index`. Run `pip check`, `python -m choir_sync --version`, and the automated tests against the installed package.

## Load result

Start a spare loopback server and run the benchmark in a second terminal. The test creates a room, verifies readiness, samples the participant clocks, verifies identical timely revisions, and restores a singer during playback. It finishes with pause, resume, and stop. All clients are protocol simulations on the host. The benchmark emits its results as JSON.

```powershell
.\.venv\Scripts\python.exe -m choir_sync serve --host 127.0.0.1 --port 18176
.\.venv\Scripts\python.exe scripts/verify_load.py --url http://127.0.0.1:18176 --singers 30 --seconds 60
```

| Check | Windows loopback result |
| --- | ---: |
| Concurrent connections | 31, one leader and 30 simulated singers |
| Duration of the exercise | 60 s |
| Time for all singers to join and report readiness | 40.8 ms |
| Playback revisions received by every client before their deadlines | 8 |
| Successful singer restores during playback | 1 |
| Clock round trips | 961 |
| Clock RTT, p95 / max | 4.485 / 11.545 ms |
| Revision receipt spread, p95 / max | 0.821 / 0.821 ms |
| Minimum scheduling lead remaining at receipt | 998.551 ms |

The load test measures server delivery on one computer. The separate [ten-minute simulation](synchronization.md#diagnostics-and-verification) with three independent clock models measured 8.03 ms p95 and 9.15 ms maximum logical spread across 1,200 clicks per client. Neither check measures headphone sound.

## Physical rehearsal sign-off

Use the [physical device checklist](physical-device-checklist.md) to record actual phone compatibility, Wi-Fi access without internet, mixed wired and Bluetooth output, and a ten-minute capture against one external clock. The early phone recording was skipped, and the provisional acoustic criterion still needs physical evidence and confirmation. No acoustic or first-rehearsal readiness result is recorded for this release verification.
