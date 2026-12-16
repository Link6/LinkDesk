using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Reflection;
using System.Windows.Forms;
using System.Drawing;
using System.Threading.Tasks;
[assembly:AssemblyTitle("LinkDesk Setup")]
[assembly:AssemblyProduct("LinkDesk")]
[assembly:AssemblyVersion("__VERSION__.0")]
[assembly:AssemblyFileVersion("__VERSION__.0")]

class Setup : Form {
    const string VersionName = "__VERSION__";
    const string Folder = "LinkDesk-v" + VersionName;
    readonly string parent = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "LinkDesk");
    readonly Label info = new Label();
    readonly CheckBox shortcut = new CheckBox();
    readonly Button install = new Button();
    readonly ProgressBar progress = new ProgressBar();
    bool running;
    bool automatic;
    bool installed;
    static void Extract(string root, Action<int> report) {
        string prefix = Path.GetFullPath(root) + Path.DirectorySeparatorChar;
        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("LinkDesk.zip"))
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
            int count = 0;
            foreach (var entry in zip.Entries) {
                var name = entry.FullName.Replace('\\', '/');
                if (!name.StartsWith(Folder + "/", StringComparison.Ordinal) || name.Contains(":")) throw new InvalidDataException(name);
                name = name.Substring(Folder.Length + 1);
                if (name.Length == 0) continue;
                var output = Path.GetFullPath(Path.Combine(root, name));
                if (!output.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException(name);
                if (name.EndsWith("/")) Directory.CreateDirectory(output);
                else {
                    Directory.CreateDirectory(Path.GetDirectoryName(output));
                    using (var src = entry.Open())
                    using (var dst = new FileStream(output, FileMode.CreateNew, FileAccess.Write)) {
                        src.CopyTo(dst);
                        if (dst.Length != entry.Length) throw new InvalidDataException(name);
                    }
                }
                report(++count * 100 / zip.Entries.Count);
            }
        }
        foreach (var item in new [] {"LinkDesk.exe", @"resources\app\electron\main\index.cjs", @"resources\native\linkdesk.node", @"resources\native\module.json"})
            if (!File.Exists(Path.Combine(root, item))) throw new InvalidDataException(item);
    }
    static void Link(Environment.SpecialFolder place, string location) {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(place), "LinkDesk.lnk"));
        link.TargetPath = Path.Combine(location,"LinkDesk.exe");
        link.WorkingDirectory = location;
        link.IconLocation = link.TargetPath + ",0";
        link.Description = "LinkDesk " + VersionName;
        link.Save();
    }
    Setup() {
        Text = "安装 LinkDesk";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        BackColor = Color.FromArgb(245,249,255);
        ForeColor = Color.FromArgb(36,58,88);
        Font = new Font("Microsoft YaHei UI",10);
        ClientSize = new Size(520,300);
        var title = new Label {Text="LinkDesk  " + VersionName, Font=new Font(Font.FontFamily,20,FontStyle.Bold)};
        title.SetBounds(30,24,460,54);
        info.Text = "为当前用户安装，保留已有版本和设备记录。\n" + Path.Combine(parent,Folder);
        info.SetBounds(32,88,456,75);
        shortcut.SetBounds(32,165,400,28);
        shortcut.Text="创建桌面快捷方式";
        shortcut.Checked=true;
        progress.SetBounds(32,204,456,6);
        install.SetBounds(336,230,152,44);
        install.Text = "安装";
        install.FlatStyle = FlatStyle.Flat;
        install.FlatAppearance.BorderSize = 0;
        install.BackColor = Color.FromArgb(188,222,255);
        install.Click += Install;
        Controls.AddRange(new Control[]{title,info,shortcut,progress,install});
        FormClosing += (o,e) => e.Cancel = running;
    }
    async void Install(object sender, EventArgs e) {
        string target = Path.Combine(parent, Folder);
        string temp = Path.Combine(parent, Guid.NewGuid().ToString("N"));
        if (Directory.Exists(target)) {
            MessageBox.Show(this, "此版本已安装。\n" + target, "LinkDesk");
            return;
        }
        running = true;
        shortcut.Enabled = install.Enabled = false;
        install.Text = "安装中…";
        try {
            Directory.CreateDirectory(temp);
            await Task.Run(() => Extract(temp, n => BeginInvoke(new Action(() => progress.Value = n))));
            Directory.Move(temp, target);
            installed = true;
            info.Text = "安装完成。请关闭旧版本后启动 LinkDesk。\n" + target;
            try {
                Link(Environment.SpecialFolder.Programs, target);
                if (shortcut.Checked) Link(Environment.SpecialFolder.DesktopDirectory, target);
                if (automatic) BeginInvoke(new Action(Close));
            } catch { info.Text = "已安装，但无法创建快捷方式。请从此处启动程序。\n" + target; }
            install.Text = "完成";
            install.Click -= Install;
            install.Click += (o,args) => Close();
            install.BackColor = Color.FromArgb(255,216,233);
        } catch(Exception ex) {
            info.Text = "安装未完成。" + ex.Message;
            install.Text = "重试";
        } finally {
            running = false;
            install.Enabled = true;
        }
    }
    [STAThread] static int Main(string[] args) {
        if (args.Length == 1 && args[0] == "--verify") {
            var root = Path.Combine(Path.GetTempPath(), "LinkDesk-QA-" + Guid.NewGuid().ToString("N"));
            try {
                Directory.CreateDirectory(root);
                Extract(root, n => {});
                return 0;
            } catch { return 1; }
            finally { if (Directory.Exists(root)) Directory.Delete(root,true); }
        }
        Application.EnableVisualStyles();
        var setup = new Setup();
        if (args.Length == 1 && args[0] == "--update") {
            setup.automatic = true;
            setup.shortcut.Checked = File.Exists(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "LinkDesk.lnk"));
            setup.Shown += setup.Install;
        }
        Application.Run(setup);
        return setup.automatic && !setup.installed ? 1 : 0;
    }
}
