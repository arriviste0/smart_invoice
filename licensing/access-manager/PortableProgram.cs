using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace VyaparAccessManagerPortable
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new AccessManagerForm());
        }
    }

    internal sealed class AccessManagerForm : Form
    {
        private readonly TextBox serviceUrl = new TextBox { Width = 360 };
        private readonly TextBox adminToken = new TextBox { Width = 360, UseSystemPasswordChar = true };
        private readonly DataGridView devices = new DataGridView { Dock = DockStyle.Fill, ReadOnly = true, AllowUserToAddRows = false, AllowUserToDeleteRows = false, AutoGenerateColumns = false, SelectionMode = DataGridViewSelectionMode.FullRowSelect, MultiSelect = false };
        private readonly Label status = new Label { AutoSize = true, Text = "Enter the Worker URL and admin token, then Refresh." };
        private readonly HttpClient http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private readonly string settingsPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "access-manager.settings.json");
        private readonly string localTokenPath = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "ADMIN_TOKEN-KEEP-PRIVATE.txt"));

        public AccessManagerForm()
        {
            Text = "Vyapar Sathi - Access Manager";
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(960, 540);
            Width = 1080;
            Height = 680;
            Font = new Font("Segoe UI", 9F);

            var top = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(12), ColumnCount = 3 };
            top.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            top.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            top.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            top.Controls.Add(new Label { Text = "Worker URL", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 0);
            top.Controls.Add(serviceUrl, 1, 0);
            var refresh = new Button { Text = "Refresh devices", AutoSize = true };
            refresh.Click += async delegate { await RefreshDevices(); };
            top.Controls.Add(refresh, 2, 0);
            top.Controls.Add(new Label { Text = "Admin token", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 1);
            top.Controls.Add(adminToken, 1, 1);
            var loadToken = new Button { Text = "Load local token", AutoSize = true };
            loadToken.Click += delegate { LoadLocalToken(true); };
            top.Controls.Add(loadToken, 2, 1);

            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Device code", DataPropertyName = "DeviceId", Width = 300 });
            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Status", DataPropertyName = "Status", Width = 75 });
            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Role", DataPropertyName = "Role", Width = 85 });
            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Platform", DataPropertyName = "Platform", Width = 105 });
            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "App", DataPropertyName = "AppVersion", Width = 60 });
            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Requested", DataPropertyName = "FirstSeen", Width = 140 });
            devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Last check", DataPropertyName = "LastSeen", AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill });

            var bottom = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, Padding = new Padding(12), FlowDirection = FlowDirection.LeftToRight };
            var approve = new Button { Text = "Approve selected", AutoSize = true };
            approve.Click += async delegate { await ChangeSelected("approve", "approve"); };
            var revoke = new Button { Text = "Block selected", AutoSize = true };
            revoke.Click += async delegate { await ChangeSelected("revoke", "block"); };
            var makeDev = new Button { Text = "Set Developer", AutoSize = true };
            makeDev.Click += async delegate { await ChangeSelected("developer", "grant Developer AI access to"); };
            var makeUser = new Button { Text = "Set Standard User", AutoSize = true };
            makeUser.Click += async delegate { await ChangeSelected("user", "set Standard User role on"); };
            var remove = new Button { Text = "Remove selected", AutoSize = true };
            remove.Click += async delegate { await RemoveSelected(); };
            bottom.Controls.Add(approve);
            bottom.Controls.Add(revoke);
            bottom.Controls.Add(makeDev);
            bottom.Controls.Add(makeUser);
            bottom.Controls.Add(remove);
            bottom.Controls.Add(new Label { Width = 24 });
            bottom.Controls.Add(status);
            Controls.Add(devices);
            Controls.Add(bottom);
            Controls.Add(top);
            LoadSavedUrl();
            LoadLocalToken(false);
        }

        private void LoadSavedUrl()
        {
            try
            {
                var saved = json.Deserialize<Settings>(File.ReadAllText(settingsPath));
                if (saved != null && !String.IsNullOrWhiteSpace(saved.ServiceUrl)) serviceUrl.Text = saved.ServiceUrl;
            }
            catch { }
        }

        private void SaveUrl()
        {
            Uri uri;
            if (!Uri.TryCreate(serviceUrl.Text.Trim(), UriKind.Absolute, out uri) || uri.Scheme != Uri.UriSchemeHttps)
            {
                MessageBox.Show("Enter a valid HTTPS Worker URL.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            File.WriteAllText(settingsPath, json.Serialize(new Settings { ServiceUrl = uri.ToString().TrimEnd('/') }));
            status.Text = "Worker URL saved locally. The admin token is never saved.";
        }

        private void LoadLocalToken(bool showMissingMessage)
        {
            try
            {
                if (!File.Exists(localTokenPath))
                {
                    if (showMissingMessage) MessageBox.Show("The local administrator token file was not found. Keep ADMIN_TOKEN-KEEP-PRIVATE.txt one folder above this portable folder.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                var token = File.ReadAllText(localTokenPath).Trim();
                if (token.Length < 32) throw new InvalidOperationException("The local administrator token file is invalid.");
                adminToken.Text = token;
                status.Text = "Administrator token loaded locally. It is not saved in app settings.";
            }
            catch (Exception ex)
            {
                if (showMissingMessage) MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private bool SetupRequest(out string baseUrl)
        {
            baseUrl = serviceUrl.Text.Trim().TrimEnd('/');
            Uri uri;
            if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out uri) || uri.Scheme != Uri.UriSchemeHttps || String.IsNullOrWhiteSpace(adminToken.Text))
            {
                MessageBox.Show("Enter your HTTPS Worker URL and admin token.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return false;
            }
            return true;
        }

        private HttpRequestMessage Request(HttpMethod method, string path)
        {
            var request = new HttpRequestMessage(method, path);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminToken.Text.Trim());
            return request;
        }

        private async System.Threading.Tasks.Task RefreshDevices()
        {
            string baseUrl;
            if (!SetupRequest(out baseUrl)) return;
            try
            {
                UseWaitCursor = true;
                status.Text = "Loading devices...";
                using (var response = await http.SendAsync(Request(HttpMethod.Get, baseUrl + "/v1/admin/devices")))
                {
                    var content = await response.Content.ReadAsStringAsync();
                    if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(content));
                    var result = json.Deserialize<DeviceList>(content) ?? new DeviceList();
                    devices.DataSource = result.Devices ?? new List<Device>();
                    status.Text = String.Format("{0} device(s). No invoice or customer data is stored here.", result.Devices == null ? 0 : result.Devices.Count);
                }
            }
            catch (Exception ex) { status.Text = "Could not load devices."; MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
            finally { UseWaitCursor = false; }
        }

        private Device SelectedDevice() { return devices.CurrentRow == null ? null : devices.CurrentRow.DataBoundItem as Device; }

        private async System.Threading.Tasks.Task ChangeSelected(string action, string display)
        {
            string baseUrl;
            if (!SetupRequest(out baseUrl)) return;
            var device = SelectedDevice();
            if (device == null) { MessageBox.Show("Select a device first.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
            var displayName = Char.ToUpper(display[0]) + display.Substring(1);
            if (MessageBox.Show(displayName + " this device?\n\n" + device.DeviceId, Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
            try
            {
                using (var response = await http.SendAsync(Request(HttpMethod.Post, baseUrl + "/v1/admin/devices/" + Uri.EscapeDataString(device.DeviceId) + "/" + action)))
                {
                    var content = await response.Content.ReadAsStringAsync();
                    if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(content));
                }
                await RefreshDevices();
            }
            catch (Exception ex) { MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }

        private async System.Threading.Tasks.Task RemoveSelected()
        {
            string baseUrl;
            if (!SetupRequest(out baseUrl)) return;
            var device = SelectedDevice();
            if (device == null) { MessageBox.Show("Select a device first.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
            if (MessageBox.Show("Remove this device record permanently?\n\n" + device.DeviceId, Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
            try
            {
                using (var response = await http.SendAsync(Request(HttpMethod.Delete, baseUrl + "/v1/admin/devices/" + Uri.EscapeDataString(device.DeviceId))))
                {
                    var content = await response.Content.ReadAsStringAsync();
                    if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(content));
                }
                await RefreshDevices();
            }
            catch (Exception ex) { MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }

        private string ReadError(string content)
        {
            try { return json.Deserialize<ApiError>(content).Error ?? "Request failed."; }
            catch { return "Request failed."; }
        }

        private sealed class Settings { public string ServiceUrl { get; set; } }
        private sealed class ApiError { public string Error { get; set; } }
        private sealed class DeviceList { public List<Device> Devices { get; set; } }
        private sealed class Device
        {
            public string DeviceId { get; set; }
            public string Status { get; set; }
            public string Role { get; set; }
            public string Platform { get; set; }
            public string AppVersion { get; set; }
            public string FirstSeen { get; set; }
            public string LastSeen { get; set; }
        }
    }
}
