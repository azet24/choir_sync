# Run ChoirSync on local Wi-Fi

## Start and connect

After installing the package, run `python -m choir_sync`. From the Windows project virtual environment, use this command.

```powershell
.\.venv\Scripts\python.exe -m choir_sync
```

The server listens on `0.0.0.0:8080` by default. It prints a host URL, detected LAN URLs, the QR code, port, and song counts. Open `http://localhost:8080/connect` on the host or choose **Połącz inne urządzenie** in the player. On the phone, scan the QR for the active Wi-Fi address or enter the corresponding URL. Start and stop the app as a regular user.

Use the `serve` subcommand to change the configuration. The `player` subcommand remains an alias.

```powershell
.\.venv\Scripts\python.exe -m choir_sync serve --host 0.0.0.0 --port 8090 --advertise 192.168.1.40 --songs-dir .\my-songs
```

Replace the example address with the host's address on the rehearsal network. `--advertise` chooses the default QR address from the addresses available through `--host`. It does not change what the server binds to. With a specific LAN bind address, use that address on the host too. With `--host 127.0.0.1`, use the host browser and expect no phone QR code. Restart the server after changing networks so the advertised addresses are refreshed.

Use `serve --lead-ms 1500` to set a longer minimum lead for shared playback commands. The default is 1,000 ms and the server can extend it based on the observed network RTT. [Synchronization details](synchronization.md)

The player is at `/`, its catalog and score endpoints are under `/api/songs`, and local assets are under `/assets`. The join page is `/connect`. The timing experiment is at `/timing-test` and uses the same server's `/ws` WebSocket with its own temporary organizer code. The QR opens the player on the selected LAN address. Internet access may be needed to install dependencies. The installed server, QR generation, and browser assets run offline.

## Troubleshoot a phone that cannot connect

1. Open the host URL first. On Windows, run `ipconfig` and check the IPv4 address under the active Wi-Fi adapter. If the terminal lists VPN or virtual adapters too, select the matching Wi-Fi address on `/connect`. Enter the printed port and `http://` scheme on the phone.
2. Verify that the host and phone are on the same Wi-Fi network or on networks allowed to reach each other. Guest Wi-Fi and access points with client isolation can prevent local devices from connecting. Use a rehearsal network that allows local device traffic.
3. If Windows Firewall blocks connections on a trusted network, open **Windows Security → Firewall & network protection → Allow an app through firewall**. Allow only the Python executable running ChoirSync on the **Private** profile. Keep the firewall enabled. Editing firewall exceptions may require administrator approval, even though starting the app does not. On a managed device, ask the administrator if settings are locked. [Microsoft guidance on allowing an app](https://support.microsoft.com/en-us/windows/security/firewall/risks-of-allowing-apps-through-windows-firewall)
4. If the terminal reports the port is in use, restart with `serve --port 8090` or another unused port. Scan the new QR code.

Use the HTTP server on a trusted local network. HTTP traffic, including timing-test organizer requests, is unencrypted. Keep the host off public port forwarding. [Microsoft guidance on network profiles](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall)
