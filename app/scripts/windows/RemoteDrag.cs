// Resolve one physical mouse-up position. The viewer owns the gesture
// throughout. This process neither starts an OLE drag nor watches input.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

static class RemoteDrag {
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(System.Drawing.Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);

    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string name, string caption);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr window, uint id,
        ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out Accessibility.IAccessible client);

    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Services {
        [PreserveSig] int QueryService(ref Guid service, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out Browser browser);
    }
    [ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Browser {
        // IShellBrowser inherits IOleWindow. Keep the native vtable order.
        [PreserveSig] int GetWindow(out IntPtr window);
        void ContextSensitiveHelp();
        void InsertMenusSB();
        void SetMenuSB();
        void RemoveMenusSB();
        void SetStatusTextSB();
        void EnableModelessSB();
        void TranslateAcceleratorSB();
        void BrowseObject();
        void GetViewStateStream();
        void GetControlWindow();
        void SendControlMsg();
        [PreserveSig] int QueryActiveShellView([MarshalAs(UnmanagedType.Interface)] out View view);
    }
    [ComImport, Guid("000214E3-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface View {
        [PreserveSig] int GetWindow(out IntPtr window);
    }

    static string ClassOf(IntPtr hwnd) {
        var name = new StringBuilder(128);
        GetClassName(hwnd,name,name.Capacity);
        return name.ToString();
    }
    static bool Contains(IntPtr parent, IntPtr child) {
        return parent != IntPtr.Zero && (parent == child || IsChild(parent,child));
    }

    // Explorer tabs share a top-level HWND. Match the actual view or
    // ShellTabWindowClass under the release, never the first tab in a list.
    static bool Matches(object window, IntPtr hit) {
        var iid = typeof(Browser).GUID;
        var service = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
        Browser browser;
        if (((Services)window).QueryService(ref service,ref iid,out browser) < 0) return false;
        IntPtr handle;
        View view;
        if (browser.QueryActiveShellView(out view) >= 0 && view != null && view.GetWindow(out handle) >= 0)
            return Contains(handle,hit);
        return browser.GetWindow(out handle) >= 0 && ClassOf(handle) == "ShellTabWindowClass" && Contains(handle,hit);
    }

    static object ExplorerFolder(dynamic shell, IntPtr root, IntPtr hit) {
        object only = null;
        int count = 0;
        foreach (dynamic window in shell.Windows()) {
            try {
                if (unchecked((int)window.HWND) != root.ToInt32()) continue;
                count++;
                only = window.Document.Folder;
                if (Matches((object)window,hit)) return only;
            } catch { only = null; }
        }
        return count == 1 ? only : null;
    }

    // Inside the item view, distinguish blank space from a child icon.
    // A file, header, or unresolvable item must never fall back to the parent.
    static bool ItemAt(System.Drawing.Point point, uint pid, out string item) {
        item = null;
        var element = AutomationElement.FromPoint(new System.Windows.Point(point.X,point.Y));
        for (int i=0; i<16 && element != null; i++) {
            var info = element.Current;
            if (info.ProcessId != pid) return false;
            var type = info.ControlType;
            if (type == ControlType.ListItem || type == ControlType.DataItem) {
                item = info.Name;
                return !String.IsNullOrEmpty(item);
            }
            if (type == ControlType.Header || type == ControlType.HeaderItem || type == ControlType.ScrollBar ||
                type == ControlType.Button || type == ControlType.Edit || type == ControlType.TreeItem) return false;
            if (type == ControlType.List || type == ControlType.DataGrid || info.ClassName == "UIItemsView" ||
                info.ClassName == "SysListView32" || info.ClassName == "SHELLDLL_DefView") return true;
            element = TreeWalker.RawViewWalker.GetParent(element);
        }
        return false;
    }

    // WorkerW may host the icons separately from the Shell's Progman.
    // Only accept that view in the process owning the real Shell desktop.
    static bool DesktopHost(IntPtr root, uint pid) {
        var shell = GetShellWindow();
        if (shell == IntPtr.Zero) return false;
        if (root == shell) return true;
        uint owner;
        return ClassOf(root) == "WorkerW" && GetWindowThreadProcessId(shell,out owner) != 0 && pid == owner;
    }

    // The desktop list can return the UI Automation root at blank points.
    // Hit-test its client directly, using the original physical screen point.
    static bool DesktopItemAt(IntPtr pane, IntPtr hit, System.Drawing.Point point, uint pid, out string item) {
        item = null;
        IntPtr list = ClassOf(hit) == "SysListView32" ? hit :
            FindWindowEx(pane,IntPtr.Zero,"SysListView32",null);
        if (list == IntPtr.Zero || !IsWindowVisible(list)) return hit == pane;
        if (hit != pane && hit != list) return ItemAt(point,pid,out item);
        const uint Client = 0xfffffffc;
        const int Self = 0, ListRole = 0x21, ItemRole = 0x22;
        try {
            var iid = typeof(Accessibility.IAccessible).GUID;
            Accessibility.IAccessible client;
            if (AccessibleObjectFromWindow(list,Client,ref iid,out client) == 0 &&
                Convert.ToInt32(client.get_accRole(Self)) == ListRole) {
                object found = client.accHitTest(point.X,point.Y);
                if ((found is int && (int)found == Self) || Object.ReferenceEquals(found,client)) return true;
                var child = found as Accessibility.IAccessible;
                if (child != null) { client = child; found = Self; }
                if (found is int) {
                    if (Convert.ToInt32(client.get_accRole(found)) != ItemRole) return false;
                    item = client.get_accName(found);
                    return !String.IsNullOrEmpty(item);
                }
            }
        } catch (COMException) { /* Try the UI Automation provider below. */ }
        return ItemAt(point,pid,out item);
    }

    [STAThread]
    static int Main(string[] args) {
        int stage = 10;
        try {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); }
            catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
            var point = new System.Drawing.Point(Int32.Parse(args[0]),Int32.Parse(args[1]));
            IntPtr hit = WindowFromPoint(point), root = GetAncestor(hit,2);
            string name = ClassOf(root);
            bool desktop = name == "Progman" || name == "WorkerW";
            if (!desktop && name != "CabinetWClass" && name != "ExploreWClass") return 10;
            uint pid;
            if (GetWindowThreadProcessId(root,out pid) == 0 ||
                !String.Equals(System.Diagnostics.Process.GetProcessById((int)pid).ProcessName,"explorer",StringComparison.OrdinalIgnoreCase)) return 10;
            if (desktop && !DesktopHost(root,pid)) return 10;
            IntPtr pane = hit;
            while (pane != IntPtr.Zero && pane != root && ClassOf(pane) != "SHELLDLL_DefView")
                pane = GetAncestor(pane,1);
            if (pane == IntPtr.Zero || pane == root) return 11;

            stage = desktop ? 20 : 12;
            string item;
            if (desktop) {
                if (!DesktopItemAt(pane,hit,point,pid,out item)) return stage;
            } else if (!ItemAt(point,pid,out item)) return stage;

            string target;
            if (desktop && item == null) {
                // Respect OneDrive and other redirected desktop locations.
                // Blank space needs neither a virtual folder nor Shell automation.
                stage = 21;
                target = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            } else {
                stage = desktop ? 22 : 13;
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
                dynamic folder = desktop ? shell.NameSpace(0) : ExplorerFolder((object)shell,root,hit);
                if (folder == null) return stage;
                stage = desktop ? 22 : 14;
                if (item == null) {
                    target = (string)folder.Self.Path;
                } else {
                    if (item == "." || item == ".." || item.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return stage;
                    dynamic child = folder.ParseName(item);
                    if (child == null || !child.IsFileSystem || !child.IsFolder || child.IsLink) return stage;
                    target = (string)child.Path;
                }
            }
            if (String.IsNullOrEmpty(target) || !Path.IsPathRooted(target) || !Directory.Exists(target)) return stage;
            IntPtr now = WindowFromPoint(point);
            if (GetAncestor(now,2) != root || !Contains(pane,now)) return 15;
            Console.WriteLine(Convert.ToBase64String(Encoding.UTF8.GetBytes(target)));
            return 0;
        } catch { return stage; }
    }
}
