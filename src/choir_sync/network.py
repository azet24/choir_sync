"""Select join URLs from the host's listening address and local interfaces."""

import socket
from collections.abc import Iterable
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv6Address, ip_address

import psutil

Address = IPv4Address | IPv6Address


@dataclass(frozen=True)
class ConnectionInfo:
    """URLs the organizer can choose from, with the advertised URL first."""

    local_url: str | None
    lan_urls: tuple[str, ...]

    @property
    def join_url(self) -> str | None:
        """Return the address used for the default QR code, if available."""
        return self.lan_urls[0] if self.lan_urls else None


def interface_addresses() -> list[Address]:
    """List addresses assigned to active interfaces, without a network probe."""
    states = psutil.net_if_stats()
    candidates = []
    for name, entries in psutil.net_if_addrs().items():
        if name in states and not states[name].isup:
            continue
        for entry in entries:
            if entry.family not in {socket.AF_INET, socket.AF_INET6}:
                continue
            address = ip_address(entry.address.split("%", 1)[0])
            candidates.append(address)
    return candidates


def _url(address: Address, port: int) -> str:
    host = f"[{address}]" if address.version == 6 else str(address)
    return f"http://{host}:{port}/"


def _lan_address(address: Address) -> bool:
    return not any(
        (
            address.is_loopback,
            address.is_unspecified,
            address.is_link_local,
            address.is_multicast,
        )
    )


def connection_info(
    host: str, port: int, interfaces: Iterable[Address], advertise: str | None = None
) -> ConnectionInfo:
    """Select LAN URLs reachable through the configured bind address family."""
    if host == "localhost":
        return _select((), f"http://localhost:{port}/", port, advertise)
    try:
        bound = ip_address(host)
    except ValueError:
        try:
            results = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except OSError as error:
            raise ValueError(f"cannot resolve bind host {host!r}") from error
        resolved = {ip_address(result[4][0].split("%", 1)[0]) for result in results}
        local = (
            f"http://{host}:{port}/"
            if any(address.is_loopback for address in resolved)
            else None
        )
        return _select(
            (address for address in resolved if _lan_address(address)),
            local,
            port,
            advertise,
        )

    local = None
    if bound.is_unspecified:
        local = _url(ip_address("127.0.0.1" if bound.version == 4 else "::1"), port)
        addresses = (
            address
            for address in interfaces
            if address.version == bound.version and _lan_address(address)
        )
    elif bound.is_loopback:
        local = _url(bound, port)
        addresses = ()
    else:
        addresses = (bound,) if _lan_address(bound) else ()
    return _select(addresses, local, port, advertise)


def _select(
    addresses: Iterable[Address], local: str | None, port: int, advertise: str | None
) -> ConnectionInfo:
    candidates = sorted(
        set(addresses), key=lambda address: (not address.is_private, int(address))
    )
    if advertise is not None:
        try:
            selected = ip_address(advertise)
        except ValueError as error:
            raise ValueError("--advertise must be a LAN IP address") from error
        if selected not in candidates:
            raise ValueError(
                "--advertise must match a LAN address reachable through --host"
            )
        candidates.remove(selected)
        candidates.insert(0, selected)
    return ConnectionInfo(local, tuple(_url(address, port) for address in candidates))
