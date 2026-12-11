using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AnnapurnaBilling
{
    internal static class Launcher
    {
        private const string EmbeddedResourceName = "VyaparSathi.index.html";
        private static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
        private static HttpListener listener;
        private static string activeUrl = "http://127.0.0.1:8080/";
        private static byte[] embeddedHtml;

        [STAThread]
        private static void Main()
        {
            try
            {
                embeddedHtml = LoadEmbeddedIndexHtml();
                listener = StartListener(out activeUrl);
                listener.BeginGetContext(HandleRequest, null);

                Process browser = OpenAppWindow(activeUrl);
                if (browser != null)
                {
                    browser.WaitForExit();
                }
                else
                {
                    MessageBox.Show(
                        "Vyapar Sathi is open in your browser at " + activeUrl + "\n\nKeep this window open while using the app, and click OK when finished.",
                        "Vyapar Sathi",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information);
                }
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

        private static byte[] LoadEmbeddedIndexHtml()
        {
            using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(EmbeddedResourceName))
            {
                if (stream == null) return null;
                using (MemoryStream ms = new MemoryStream())
                {
                    stream.CopyTo(ms);
                    return ms.ToArray();
                }
            }
        }

        private static HttpListener StartListener(out string url)
        {
            int[] ports = { 8080, GetFreePort() };
            Exception lastErr = null;
            foreach (int port in ports)
            {
                string candidate = "http://127.0.0.1:" + port + "/";
                HttpListener l = new HttpListener();
                try
                {
                    l.Prefixes.Add(candidate);
                    l.Start();
                    url = candidate;
                    return l;
                }
                catch (Exception ex)
                {
                    lastErr = ex;
                    try { l.Close(); } catch { }
                }
            }
            throw lastErr ?? new InvalidOperationException("Could not bind local server port.");
        }

        private static int GetFreePort()
        {
            TcpListener tcp = new TcpListener(IPAddress.Loopback, 0);
            tcp.Start();
            int port = ((IPEndPoint)tcp.LocalEndpoint).Port;
            tcp.Stop();
            return port;
        }

        private static Process OpenAppWindow(string url)
        {
            string profilePath = Path.Combine(Path.GetTempPath(), "VyaparSathiDesktopProfile");
            string arguments = "--app=" + url + " --user-data-dir=\"" + profilePath + "\" --no-first-run --no-default-browser-check";
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] browsers = {
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                Path.Combine(localAppData, @"Google\Chrome\Application\chrome.exe"),
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe"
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
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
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
                if (String.Equals(requested, "__ocr" + Path.DirectorySeparatorChar + "env", StringComparison.OrdinalIgnoreCase))
                {
                    byte[] envJson = Encoding.UTF8.GetBytes(ReadLocalEnvJson());
                    context.Response.ContentType = "application/json; charset=utf-8";
                    context.Response.AddHeader("Cache-Control", "no-store");
                    context.Response.ContentLength64 = envJson.Length;
                    context.Response.OutputStream.Write(envJson, 0, envJson.Length);
                    context.Response.Close();
                    return;
                }
                if (String.Equals(requested, "index.html", StringComparison.OrdinalIgnoreCase) && embeddedHtml != null)
                {
                    context.Response.ContentType = "text/html; charset=utf-8";
                    context.Response.ContentLength64 = embeddedHtml.Length;
                    context.Response.AddHeader("Cache-Control", "no-cache");
                    context.Response.OutputStream.Write(embeddedHtml, 0, embeddedHtml.Length);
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

        private static string ReadLocalEnvJson()
        {
            string[] candidates = {
                Path.Combine(Root, ".env"),
                Path.GetFullPath(Path.Combine(Root, "..", ".env"))
            };
            string envFile = null;
            foreach (string c in candidates)
            {
                if (File.Exists(c)) { envFile = c; break; }
            }
            if (envFile == null) return "{}";

            string[] allowed = {
                "AI_PROVIDER", "GROQ_API_KEY", "GROQ_MODEL",
                "GEMINI_API_KEY", "GEMINI_MODEL",
                "OPENAI_API_KEY", "OPENAI_MODEL",
                "CLAUDE_API_KEY", "CLAUDE_MODEL",
                "DOCUMENT_AI_ENDPOINT", "DOCUMENT_AI_TOKEN",
                "PADDLE_OCR_URL"
            };
            StringBuilder sb = new StringBuilder("{");
            bool first = true;
            try
            {
                foreach (string raw in File.ReadAllLines(envFile, Encoding.UTF8))
                {
                    string line = raw.Trim();
                    if (line.Length == 0 || line.StartsWith("#")) continue;
                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    string k = line.Substring(0, eq).Trim().ToUpperInvariant();
                    string v = line.Substring(eq + 1).Trim().Trim('"', '\'');
                    if (v.Length == 0 || Array.IndexOf(allowed, k) < 0) continue;
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append('"').Append(JsonEscape(k)).Append("\":\"").Append(JsonEscape(v)).Append('"');
                }
            }
            catch { return "{}"; }
            sb.Append('}');
            return sb.ToString();
        }

        private static string JsonEscape(string s)
        {
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "").Replace("\n", "");
        }
    }
}
