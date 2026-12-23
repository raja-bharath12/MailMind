self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {
    title: "MailMind reminder",
    body: "Tap to view your upcoming deadline.",
    tag: "mailmind-general",
    reminderId: null,
    url: "/",
    actions: []
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  const options = {
    body: payload.body,
    icon: "/icon.svg",
    badge: "/icon.svg",
    tag: payload.tag || "mailmind-general",
    renotify: true,
    data: {
      reminderId: payload.reminderId,
      url: payload.url || (payload.reminderId ? `/?reminderId=${encodeURIComponent(String(payload.reminderId))}` : "/")
    },
    actions: Array.isArray(payload.actions) ? payload.actions : []
  };

  event.waitUntil(self.registration.showNotification(payload.title || "MailMind", options));
});

self.addEventListener("notificationclick", (event) => {
  const action = event.action || "";
  const data = event.notification.data || {};
  const rawId = data.reminderId;
  const reminderId = Number.isInteger(Number(rawId)) && Number(rawId) > 0 ? Number(rawId) : null;
  event.notification.close();

  // Inline Done / Snooze 1h notification buttons update the database directly.
  if (reminderId && (action === "done" || action === "snooze_1h")) {
    event.waitUntil(
      fetch(`/api/reminders/${encodeURIComponent(String(reminderId))}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      }).catch(() => undefined)
    );
    return;
  }

  const targetUrl = data.url || (reminderId ? `/?reminderId=${encodeURIComponent(String(reminderId))}` : "/");

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.postMessage({ type: "OPEN_REMINDER", reminderId });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: "PUSH_SUBSCRIPTION_CHANGED" });
      }
    })
  );
});
