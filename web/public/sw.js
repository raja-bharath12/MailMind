self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawId = event.notification.data && event.notification.data.reminderId;
  const reminderId = Number.isInteger(Number(rawId)) && Number(rawId) > 0 ? Number(rawId) : null;
  const targetUrl = reminderId ? `/?reminderId=${encodeURIComponent(String(reminderId))}` : "/";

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
