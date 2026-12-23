self.addEventListener("install", () => {
  // Wait for user confirmation ("Update now") before replacing an open tab's worker.
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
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
    icon: "/icon-192.png",
    badge: "/badge-96.png",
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

  if (data.kind === "app_update") {
    event.waitUntil(
      self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
        for (const client of clients) {
          if ("navigate" in client && "focus" in client) {
            return client.navigate(client.url).then((c) => (c ? c.focus() : undefined)).catch(() => client.focus());
          }
        }
        if (self.clients.openWindow) return self.clients.openWindow("/");
      })
    );
    return;
  }

  // Inline Done / Snooze 1h notification buttons update the database directly.
  // If offline or auth expired, open the reminder so the user can retry immediately.
  if (reminderId && (action === "done" || action === "snooze_1h")) {
    const fallbackUrl = `/?reminderId=${encodeURIComponent(String(reminderId))}`;
    event.waitUntil(
      fetch(`/api/reminders/${encodeURIComponent(String(reminderId))}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      })
        .then((res) => {
          if (!res.ok && self.clients.openWindow) {
            return self.clients.openWindow(fallbackUrl);
          }
          return undefined;
        })
        .catch(() => {
          if (self.clients.openWindow) {
            return self.clients.openWindow(fallbackUrl);
          }
          return undefined;
        })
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
    (async () => {
      let renewed = false;
      try {
        const appServerKey = event.oldSubscription && event.oldSubscription.options
          ? event.oldSubscription.options.applicationServerKey
          : null;
        let sub = event.newSubscription || null;
        if (!sub && appServerKey) {
          sub = await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: appServerKey
          });
        }
        if (sub) {
          const json = sub.toJSON();
          const res = await fetch("/api/push/subscribe", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              endpoint: sub.endpoint,
              keys: {
                p256dh: (json.keys && json.keys.p256dh) || "",
                auth: (json.keys && json.keys.auth) || ""
              },
              deviceLabel: "Browser (auto-renewed)"
            })
          });
          renewed = res.ok;
        }
      } catch {
        renewed = false;
      }

      if (!renewed) {
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clients) {
          client.postMessage({ type: "PUSH_SUBSCRIPTION_CHANGED" });
        }
      }
    })()
  );
});
