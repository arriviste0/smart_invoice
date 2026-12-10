using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AnnapurnaBilling
{
    internal static class Launcher
    {
        private const string Url = "http://127.0.0.1:8080/";
        private static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
        private static HttpListener listener;

        [STAThread]
        private static void Main()
        {
            try
            {
                listener = new HttpListener();
                listener.Prefixes.Add(Url);
                listener.Start();
                listener.BeginGetContext(HandleRequest, null);

                Process browser = OpenAppWindow();
                if (browser != null) browser.WaitForExit();
            }
            catch (Exception error)
            {
                try { File.WriteAllText(Path.Combine(Root, "VyaparSathiLauncher-error.log"), error.ToString()); } catch { }
                MessageBox.Show("Could not start Vyapar Sathi.\n\n" + error.Message, "Vyapar Sathi", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            finally
            {
                if (listener != null && listener.IsListening) listener.Stop();
            }
        }

        private static Process OpenAppWindow()
        {
            string profilePath = Path.Combine(Path.GetTempPath(), "VyaparSathiDesktopProfile");
            string arguments = "--app=" + Url + " --user-data-dir=\"" + profilePath + "\" --no-first-run --no-default-browser-check";
            string[] browsers = {
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
            };
            foreach (string browser in browsers)
            {
                if (File.Exists(browser)) {
                    // An isolated profile makes Chrome return a process that remains alive.
                    // Without it, an already-running Chrome can immediately hand off the URL
                    // and this launcher would stop its local web server too soon.
                    return Process.Start(new ProcessStartInfo(browser, arguments) { UseShellExecute = false });
                }
            }
            Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
            return null;
        }

        private static void HandleRequest(IAsyncResult result)
        {
            HttpListenerContext context = null;
            try
            {
                context = listener.EndGetContext(result);
                listener.BeginGetContext(HandleRequest, null);
                string requested = context.Request.Url.AbsolutePath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
                if (String.IsNullOrEmpty(requested)) requested = "index.html";
                if (String.Equals(requested, "__license" + Path.DirectorySeparatorChar + "device-id", StringComparison.OrdinalIgnoreCase))
                {
                    byte[] deviceJson = Encoding.UTF8.GetBytes("{\"deviceId\":\"windows-" + GetAnonymousDeviceId() + "\"}");
                    context.Response.ContentType = "application/json; charset=utf-8";
                    context.Response.ContentLength64 = deviceJson.Length;
                    context.Response.OutputStream.Write(deviceJson, 0, deviceJson.Length);
                    context.Response.Close();
                    return;
                }
                string filePath = Path.GetFullPath(Path.Combine(Root, requested));
                string rootPath = Path.GetFullPath(Root);
                if (!filePath.StartsWith(rootPath, StringComparison.OrdinalIgnoreCase) || !File.Exists(filePath))
                {
                    context.Response.StatusCode = 404;
                    context.Response.Close();
                    return;
                }
                byte[] content = File.ReadAllBytes(filePath);
                context.Response.ContentType = MimeType(Path.GetExtension(filePath));
                context.Response.ContentLength64 = content.Length;
                context.Response.AddHeader("Cache-Control", "no-cache");
                context.Response.OutputStream.Write(content, 0, content.Length);
                context.Response.Close();
            }
            catch
            {
                if (context != null) {
                    try { context.Response.StatusCode = 500; context.Response.Close(); } catch { }
                }
            }
        }

        private static string MimeType(string extension)
        {
            switch (extension.ToLowerInvariant())
            {
                case ".html": return "text/html; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".json": return "application/manifest+json";
                case ".css": return "text/css; charset=utf-8";
                case ".png": return "image/png";
                case ".svg": return "image/svg+xml";
                case ".ico": return "image/x-icon";
                default: return "application/octet-stream";
            }
        }

        // Hashes the Windows MachineGuid locally. Only this one-way code is sent
        // to the activation service; no username, files, or billing data is read.
        private static string GetAnonymousDeviceId()
        {
            string machineGuid = Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Cryptography", "MachineGuid", null) as string;
            if (String.IsNullOrWhiteSpace(machineGuid)) machineGuid = Environment.MachineName;
            using (SHA256 hash = SHA256.Create())
            {
                byte[] digest = hash.ComputeHash(Encoding.UTF8.GetBytes("com.annapurna.billing:" + machineGuid));
                return Convert.ToBase64String(digest).Replace('+', '-').Replace('/', '_').TrimEnd('=');
            }
        }
    }
}
