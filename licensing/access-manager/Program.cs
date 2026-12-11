using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;

namespace VyaparAccessManager;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new AccessManagerForm());
    }
}

internal sealed class AccessManagerForm : Form
{
    private readonly TextBox serviceUrl = new() { Width = 360, PlaceholderText = "https://your-worker.workers.dev" };
    private readonly TextBox adminToken = new() { Width = 360, UseSystemPasswordChar = true, PlaceholderText = "Admin token (not saved)" };
    private readonly DataGridView devices = new() { Dock = DockStyle.Fill, ReadOnly = true, AllowUserToAddRows = false, AllowUserToDeleteRows = false, AutoGenerateColumns = false, SelectionMode = DataGridViewSelectionMode.FullRowSelect, MultiSelect = false };
    private readonly Label status = new() { AutoSize = true, Text = "Enter the Worker URL and admin token, then Refresh." };
    private readonly HttpClient http = new() { Timeout = TimeSpan.FromSeconds(20) };
    private readonly string settingsPath = Path.Combine(AppContext.BaseDirectory, "access-manager.settings.json");

    public AccessManagerForm()
    {
        Text = "Vyapar Sathi — Access Manager";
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
        refresh.Click += async (_, _) => await RefreshDevices();
        top.Controls.Add(refresh, 2, 0);
        top.Controls.Add(new Label { Text = "Admin token", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 1);
        top.Controls.Add(adminToken, 1, 1);
        var saveUrl = new Button { Text = "Save URL", AutoSize = true };
        saveUrl.Click += (_, _) => SaveUrl();
        top.Controls.Add(saveUrl, 2, 1);

        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Device code", DataPropertyName = nameof(Device.DeviceId), Width = 300 });
        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Status", DataPropertyName = nameof(Device.Status), Width = 75 });
        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Role", DataPropertyName = nameof(Device.Role), Width = 85 });
        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Platform", DataPropertyName = nameof(Device.Platform), Width = 105 });
        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "App", DataPropertyName = nameof(Device.AppVersion), Width = 60 });
        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Requested", DataPropertyName = nameof(Device.FirstSeen), Width = 140 });
        devices.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "Last check", DataPropertyName = nameof(Device.LastSeen), AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill });

        var bottom = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, Padding = new Padding(12), FlowDirection = FlowDirection.LeftToRight };
        var approve = new Button { Text = "Approve selected", AutoSize = true };
        approve.Click += async (_, _) => await ChangeSelected("approve", "approve");
        var revoke = new Button { Text = "Block selected", AutoSize = true };
        revoke.Click += async (_, _) => await ChangeSelected("revoke", "block");
        var makeDev = new Button { Text = "Set Developer", AutoSize = true };
        makeDev.Click += async (_, _) => await ChangeSelected("developer", "grant Developer AI access to");
        var makeUser = new Button { Text = "Set Standard User", AutoSize = true };
        makeUser.Click += async (_, _) => await ChangeSelected("user", "set Standard User role on");
        var remove = new Button { Text = "Remove selected", AutoSize = true };
        remove.Click += async (_, _) => await RemoveSelected();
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
    }

    private void LoadSavedUrl()
    {
        try
        {
            var saved = JsonSerializer.Deserialize<Settings>(File.ReadAllText(settingsPath));
            if (!string.IsNullOrWhiteSpace(saved?.ServiceUrl)) serviceUrl.Text = saved.ServiceUrl;
        }
        catch { }
    }

    private void SaveUrl()
    {
        if (!Uri.TryCreate(serviceUrl.Text.Trim(), UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps)
        {
            MessageBox.Show("Enter a valid HTTPS Worker URL.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        File.WriteAllText(settingsPath, JsonSerializer.Serialize(new Settings { ServiceUrl = uri.ToString().TrimEnd('/') }));
        status.Text = "Worker URL saved locally. The admin token is never saved.";
    }

    private bool SetupRequest(out string baseUrl)
    {
        baseUrl = serviceUrl.Text.Trim().TrimEnd('/');
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps || string.IsNullOrWhiteSpace(adminToken.Text))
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

    private async Task RefreshDevices()
    {
        if (!SetupRequest(out var baseUrl)) return;
        try
        {
            UseWaitCursor = true;
            status.Text = "Loading devices…";
            using var response = await http.SendAsync(Request(HttpMethod.Get, baseUrl + "/v1/admin/devices"));
            var content = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(content));
            var result = JsonSerializer.Deserialize<DeviceList>(content, JsonOptions()) ?? new DeviceList();
            devices.DataSource = result.Devices ?? [];
            status.Text = $"{result.Devices?.Count ?? 0} device(s). No invoice or customer data is stored here.";
        }
        catch (Exception ex) { status.Text = "Could not load devices."; MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        finally { UseWaitCursor = false; }
    }

    private Device? SelectedDevice() => devices.CurrentRow?.DataBoundItem as Device;

    private async Task ChangeSelected(string action, string display)
    {
        if (!SetupRequest(out var baseUrl)) return;
        var device = SelectedDevice();
        if (device is null) { MessageBox.Show("Select a device first.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
        if (MessageBox.Show($"{char.ToUpper(display[0]) + display[1..]} this device?\n\n{device.DeviceId}", Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        try
        {
            using var response = await http.SendAsync(Request(HttpMethod.Post, baseUrl + "/v1/admin/devices/" + Uri.EscapeDataString(device.DeviceId) + "/" + action));
            var content = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(content));
            await RefreshDevices();
        }
        catch (Exception ex) { MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    private async Task RemoveSelected()
    {
        if (!SetupRequest(out var baseUrl)) return;
        var device = SelectedDevice();
        if (device is null) { MessageBox.Show("Select a device first.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
        if (MessageBox.Show($"Remove this device record permanently?\n\n{device.DeviceId}", Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) return;
        try
        {
            using var response = await http.SendAsync(Request(HttpMethod.Delete, baseUrl + "/v1/admin/devices/" + Uri.EscapeDataString(device.DeviceId)));
            var content = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode) throw new InvalidOperationException(ReadError(content));
            await RefreshDevices();
        }
        catch (Exception ex) { MessageBox.Show(ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error); }
    }

    private static JsonSerializerOptions JsonOptions() => new() { PropertyNameCaseInsensitive = true };
    private static string ReadError(string content)
    {
        try { return JsonSerializer.Deserialize<ApiError>(content, JsonOptions())?.Error ?? "Request failed."; }
        catch { return "Request failed."; }
    }

    private sealed class Settings { public string? ServiceUrl { get; set; } }
    private sealed class ApiError { public string? Error { get; set; } }
    private sealed class DeviceList { public List<Device>? Devices { get; set; } }
    private sealed class Device
    {
        public string DeviceId { get; set; } = "";
        public string Status { get; set; } = "";
        public string Role { get; set; } = "user";
        public string Platform { get; set; } = "";
        public string AppVersion { get; set; } = "";
        public string FirstSeen { get; set; } = "";
        public string LastSeen { get; set; } = "";
    }
}
