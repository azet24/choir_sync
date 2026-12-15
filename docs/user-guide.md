# ChoirSync user guide

## Organizer setup

Install ChoirSync on the computer that will host the rehearsal. Use Python 3.11 or newer. The [README](../README.md) shows a development install. To build an installable set of wheels for a computer without internet access, run the first command on a connected computer with the same OS, CPU architecture, and Python version as the target host. Transfer the `wheelhouse` folder to the host.

```powershell
python -m pip wheel --wheel-dir .\wheelhouse .
```

On the host, create a virtual environment and install from the transferred folder.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --no-index --find-links .\wheelhouse choir-sync
.\.venv\Scripts\python.exe -m choir_sync
```

On Linux or macOS, use `python3` to create the environment and `.venv/bin/python` to run the installed application. The same host can be used without internet after installation. Keep the computer awake and connected to the rehearsal Wi-Fi. Each singer must use a network that can reach the host.

The host terminal shows its LAN URLs and a join QR code. On the host, open `http://localhost:8080/connect` to display the QR at a larger size or to choose a different network adapter. If a phone can’t connect, use the [LAN troubleshooting guide](lan-server.md).

## Lead a rehearsal

1. Open the player and choose the song. In **Próba zespołowa**, enter your name and select **Utwórz próbę**. Open **Zaproś kodem QR** so singers can scan the invitation to this room. If the panel lists several addresses, choose the one for the rehearsal Wi-Fi. You can also share the eight-character code.
2. Select the song, tempo, and playback range. **Własne takty** selects a first and last measure. Turn on **Zapętl zakres** to repeat the range or choose **Odliczanie** for a count-in.
3. Check the participant list for readiness. Use **Odtwórz**, **Wstrzymaj**, and **Zatrzymaj** to control the shared transport. Use **Przekaż prowadzenie** to hand control to another singer.
4. If the leader loses the connection, ChoirSync preserves the shared timeline during its short recovery window. After that window expires, playback stops and a remaining member can select **Przejmij prowadzenie**. An intentional leader departure stops playback and hands off immediately when another member is connected.

## Sing or practice on your own

1. Scan the rehearsal invitation to fill in the room code, enter your name, and select **Dołącz**. If you opened the server’s general LAN URL or used its QR code, enter the room code yourself.
2. Plug in or connect your headphones. Tap **Włącz dźwięk**, adjust your part in **Mikser głosów**, and select **Gotowość do próby** once available. The personal mix stays in your browser.
3. Leave **Podążaj za prowadzącym** on to hear the shared rehearsal. Turn it off to practice your own tempo or range with the room still open. Turn it back on to rejoin the shared timeline. Joining a loop may wait for the next eligible measure.
4. If your connection or audio stops, keep the same unhidden tab open. When prompted, use **Przywróć dźwięk** and check your headphone setup. If your membership expired, enter the room code again. A browser may suspend playback when the phone is locked or the tab is backgrounded.

Saved headphone corrections are optional. See the [calibration and recovery guide](calibration.md) for using the synchronized clicks, confirming a setup, or skipping calibration. Physical output alignment must be measured on the headphones used at rehearsal. Browser timing indicators describe the clock and scheduling state.

Use **Brzmienie** to choose Łagodne (triangle wave), Organy, Fortepian, or Czysta sinusoida. The choice applies to all voices from the next note, in your current tab. It stays selected when you change songs or reload the tab. Notes already playing keep their sound until they end.

Stop the server with Ctrl+C after rehearsal. Starting it again creates a fresh session list. Songs remain on disk and personal mixer or headphone preferences remain in the browser that saved them.
