// Own the delayed CF_HDROP on a separate message loop. Explorer can wait for
// a download without blocking the Electron loop that drives that download.
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

sealed class ClipboardOwner : NativeWindow {
    const uint Drop = 15;
    const int Render = 0x305, RenderAll = 0x306, Lost = 0x307;
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] static extern IntPtr GetOpenClipboardWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr handle);

    static bool Put(uint format, byte[] data) {
        var mem = GlobalAlloc(0x42,(UIntPtr)(uint)data.Length);
        if (mem == IntPtr.Zero) return false;
        var ptr = GlobalLock(mem);
        if (ptr != IntPtr.Zero) {
            Marshal.Copy(data,0,ptr,data.Length);
            GlobalUnlock(mem);
            if (SetClipboardData(format,mem) != IntPtr.Zero) return true;
        }
        GlobalFree(mem);
        return false;
    }
    uint parent;
    bool rendered;
    bool Publish(uint expected) {
        for (int i=0; !OpenClipboard(Handle); i++) {
            if (i>=20) return false;
            Thread.Sleep(25);
        }
        try {
            if (GetClipboardSequenceNumber()!=expected || !EmptyClipboard()) return false;
            Put(RegisterClipboardFormat("CanIncludeInClipboardHistory"),BitConverter.GetBytes(0));
            Put(RegisterClipboardFormat("CanUploadToCloudClipboard"),BitConverter.GetBytes(0));
            Put(RegisterClipboardFormat("Preferred DropEffect"),BitConverter.GetBytes(1));
            SetClipboardData(Drop,IntPtr.Zero);
            return IsClipboardFormatAvailable(Drop);
        } finally { CloseClipboard(); }
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg==Lost) { Application.ExitThread(); return; }
        // Never fetch files on shutdown or on format enumeration.
        if (m.Msg==RenderAll) return;
        if (m.Msg!=Render) { base.WndProc(ref m); return; }
        if (rendered || m.WParam.ToInt64()!=Drop) return;
        uint pid;
        GetWindowThreadProcessId(GetOpenClipboardWindow(),out pid);
        if (pid==parent) return;
        Console.WriteLine("PASTE");
        string line=Console.ReadLine();
        if (String.IsNullOrEmpty(line)) { Application.ExitThread(); return; }
        byte[] paths=Convert.FromBase64String(line);
        byte[] data=new byte[20+paths.Length];
        data[0]=20; // DROPFILES.pFiles
        data[16]=1; // DROPFILES.fWide
        Buffer.BlockCopy(paths,0,data,20,paths.Length);
        // The consumer already holds the clipboard open during WM_RENDERFORMAT.
        rendered=Put(Drop,data);
        if (!rendered) { Application.ExitThread(); return; }
        Console.WriteLine("DONE "+GetClipboardSequenceNumber());
    }
    [STAThread]
    static int Main(string[] args) {
        try {
            var owner=new ClipboardOwner();
            owner.parent=UInt32.Parse(args[2]);
            var process=Process.GetProcessById((int)owner.parent);
            var watcher=new Thread(delegate() { process.WaitForExit(); Environment.Exit(0); });
            watcher.IsBackground=true;
            watcher.Start();
            owner.CreateHandle(new CreateParams { Parent=new IntPtr(-3) });
            if (!owner.Publish(UInt32.Parse(args[0])) || GetClipboardOwner()!=owner.Handle) return 2;
            Console.WriteLine("READY "+GetClipboardSequenceNumber());
            Application.Run();
            owner.DestroyHandle();
            return 0;
        } catch { return 1; }
    }
}
