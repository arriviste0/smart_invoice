# Vyapar Sathi Access Manager

`portable\VyaparAccessManager.exe` is a portable Windows program. It stores only the Worker URL beside itself. The administrator token is required each time and is never written to disk.

Use it after deploying `../cloudflare-worker`:

1. Paste the Worker HTTPS URL and your `ADMIN_TOKEN`.
2. Select **Refresh devices**.
3. Pending codes were requested by installed apps. Select one and choose **Approve selected**, **Block selected**, or **Remove selected**.

Blocking is applied on the device's next successful internet check. An approved device can work offline for the period configured in the Worker (30 days by default).
