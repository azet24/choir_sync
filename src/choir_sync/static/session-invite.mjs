const CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

export function mountInvitation() {
  const el = (id) => document.getElementById(id);
  const panel = el("session-invite");
  const content = el("invite-content");
  const status = el("invite-status");
  const select = el("invite-address");
  const link = el("invite-url");
  const image = el("invite-qr");
  const initialCode = new URL(location.href).searchParams.get("join")?.trim().toUpperCase();
  if (CODE.test(initialCode ?? "")) el("session-code").value = initialCode;

  let code = null;
  let urls = null;
  let request = null;

  function showAddress() {
    if (!code || !urls?.length || !panel.open) return;
    const url = new URL(urls[select.selectedIndex]);
    url.searchParams.set("join", code);
    link.href = url.href;
    link.textContent = url.href;
    image.src = `/join-qr/${select.selectedIndex}.png?${url.searchParams}`;
    content.hidden = false;
  }

  async function show() {
    if (!code || !panel.open) return;
    status.textContent = "";
    if (!urls) {
      status.textContent = "Wczytywanie adresów…";
      request ??= fetch("/api/connection").then(async (response) => {
        if (!response.ok) throw new Error("LAN addresses unavailable");
        const info = await response.json();
        urls = info.lan_urls;
        select.replaceChildren(...urls.map((url) => new Option(url)));
      }).finally(() => { request = null; });
      try {
        await request;
      } catch {
        status.textContent = "Nie udało się wczytać adresów serwera.";
        return;
      }
    }
    status.textContent = urls.length ? "" : "Brak adresu dla telefonu. Sprawdź Wi‑Fi i adres nasłuchiwania serwera.";
    showAddress();
  }

  panel.addEventListener("toggle", show);
  select.addEventListener("change", showAddress);

  return (rehearsalCode) => {
    if (rehearsalCode === code) return;
    code = rehearsalCode;
    panel.hidden = !code;
    content.hidden = true;
    image.removeAttribute("src");
    if (!code) panel.open = false;
    else show();
  };
}
