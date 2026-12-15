# ChoirSync

ChoirSync is a local Wi-Fi rehearsal app for choirs. The LAN server hosts the standalone player for each singer's personal mix of synthesized parts. It includes an original SATB exercise and accepts additional JSON songs.

See the [user guide](docs/user-guide.md) for organizer and singer workflows, including installing from an offline wheelhouse.

## Install on Windows

Use Python 3.11 or newer. Run these commands from the repository root in PowerShell. If `python` opens the Microsoft Store or is unavailable, substitute the full path to your installed `python.exe` in the first command.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
.\.venv\Scripts\python.exe -m choir_sync
```

Use `-m choir_sync --help` to see the available options. Installing development tools may require internet access.

## Connect and practice

Open `http://localhost:8080` on the host. On a phone connected to the same Wi-Fi, scan the QR code in the terminal or open the LAN URL printed next to it. If the host has several addresses, choose the one for the phone’s Wi-Fi on the [connection page](http://localhost:8080/connect). The page shows a QR code for the selected address. See [LAN setup and troubleshooting](docs/lan-server.md) for bind options, address selection, and Windows Firewall.

Choose the exercise and tap **Włącz dźwięk**. Choose a named section or **Własne takty** for a measure range. **Zapętl zakres** repeats the range. Voice mixing settings, including emphasis, mute, and solo, are saved in that browser for each song.

## Rehearse as a group

Open the same LAN URL on all devices. The leader enters a name in **Próba zespołowa** and selects **Utwórz próbę**. Other singers enter their own name and the eight-character code, then select **Dołącz**.

The leader can open **Zaproś kodem QR** to display a rehearsal invitation. Scanning it opens the player with the rehearsal code filled in. The singer enters a name and selects **Dołącz**.

Enable audio on each phone. Once the network clock is ready, use **Gotowość do próby** to tell the leader you are ready. The leader controls the shared song, playback range, tempo, countdown, and transport. To practice on your own while staying in the room, turn off **Podążaj za prowadzącym**. Use **Przekaż prowadzenie** to hand control to another singer.

Keep the rehearsal tab visible. If audio is interrupted, tap **Przywróć dźwięk** and check your headphone setup. If the connection drops, the tab attempts to rejoin and warns that any brief local playback is unsynchronized. If the leader cannot return within 15 seconds of the server detecting the loss, playback stops and a remaining singer can choose **Przejmij prowadzenie**.

Open **Kalibracja słuchawek** to save or reuse a correction for a named setup, or choose **Pomiń**. A positive correction schedules the signal earlier. You can still enable audio, follow playback, and mark yourself ready if you skip calibration. See the [calibration and recovery guide](docs/calibration.md) for the click test and recovery steps.

Choose **Czysta sinusoida** or another sound in **Brzmienie**. The choice applies to all voices in the current tab and takes effect from the next note. It is kept when you change songs or reload the tab.

To add songs, place JSON files in a folder and pass it at startup. The server validates each file and reports invalid files in the terminal.

```powershell
.\.venv\Scripts\python.exe -m choir_sync serve --songs-dir .\my-songs
```

See the [song format](docs/song-format.md) for examples and file requirements.

## Run the headphone timing test

With the LAN server running, open `/timing-test` on each device and tap **Włącz dźwięk**. Start a test under **Uruchom próbę jako organizator** using the temporary code in the terminal. Use 20 clicks to check the setup and 600 clicks for the ten-minute run. The dedicated `timing-test` command remains available. See the [timing test procedure](docs/timing-test.md) for recording and evaluating the headphone outputs.

## Development checks

```powershell
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\python.exe -m ruff check .
.\.venv\Scripts\python.exe -m ruff format --check .
node --test tests/*.test.mjs
```

Node is only needed for the timing math tests. On Linux or macOS, use `python3` to create the virtual environment and `.venv/bin/python` for the Python commands.

See the [implementation plan](docs/implementation-plan.md) for milestones and the [architecture notes](docs/architecture.md) for the application boundaries.
