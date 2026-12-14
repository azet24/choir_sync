const el = (id) => document.getElementById(id);

try {
  const response = await fetch("/api/connection");
  if (!response.ok) throw new Error("connection information unavailable");
  const { lan_urls: urls, song_count: count, skipped } = await response.json();
  el("library-status").textContent = `Utwory gotowe: ${count}. Pominięte pliki: ${skipped}.`;
  if (urls.length === 0) {
    el("status").textContent = "Brak adresu dla telefonu. Sprawdź połączenie z Wi‑Fi i adres nasłuchiwania serwera.";
  } else {
    const select = el("address");
    const showAddress = () => {
      const link = el("join-url");
      link.href = urls[select.selectedIndex];
      link.textContent = urls[select.selectedIndex];
      el("qr").src = `/join-qr/${select.selectedIndex}.png`;
    };
    for (const url of urls) select.add(new Option(url));
    select.addEventListener("change", showAddress);
    showAddress();
    el("join").hidden = false;
    el("status").textContent = "";
  }
} catch {
  el("status").textContent = "Nie udało się wczytać adresów serwera.";
}
