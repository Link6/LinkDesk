// Windows x64, one focused LinkDesk viewer. Only the seven named switches
// below are routed. Text and all other keys stay on the normal Windows path.
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

static class MacModifiers {
    const int WH_KEYBOARD_LL = 13, MessageId = 0x8000 + 0x4D1;
    static readonly int[] keys = { 0x5B, 0x5C, 0xA4, 0xA5, 0xA2, 0xA3, 0x14 };
    static readonly bool[] held = new bool[keys.Length];
    delegate IntPtr KeyboardProc(int code, IntPtr message, IntPtr data);
    static readonly KeyboardProc callback = Filter;
    static IntPtr viewer;
    static uint owner;

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int kind, KeyboardProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);

    static bool Owned() {
        uint pid;
        return GetWindowThreadProcessId(viewer, out pid) != 0 && pid == owner;
    }

    static IntPtr Filter(int code, IntPtr message, IntPtr data) {
        if (code == 0 && GetForegroundWindow() == viewer && Owned()) {
            int index = Array.IndexOf(keys, Marshal.ReadInt32(data));
            if (index >= 0) {
                bool down = (Marshal.ReadInt32(data, 8) & 0x80) == 0;
                // Don't swallow the release of a key held before entering the viewer.
                if (held[index] && down) return (IntPtr)1;
                if (held[index] != down && PostMessage(viewer, MessageId, (IntPtr)index, down ? (IntPtr)1 : IntPtr.Zero)) {
                    held[index] = down;
                    return (IntPtr)1;
                }
            }
        }
        return CallNextHookEx(IntPtr.Zero, code, message, data);
    }

    static int Main(string[] args) {
        if (args.Length != 2 || !UInt32.TryParse(args[0], out owner)) return 1;
        viewer = new IntPtr(Int64.Parse(args[1]));
        // Electron may report focus before Windows finishes activation.
        // Check ownership here and require actual foreground on every event.
        if (!Owned()) return 2;
        // Closing the private parent pipe, including on a crash, ends the hook.
        using (var control = new Control()) {
            control.CreateControl();
            var hook = SetWindowsHookEx(WH_KEYBOARD_LL, callback, GetModuleHandle(null), 0);
            if (hook == IntPtr.Zero) return 3;
            try {
                if (!PostMessage(viewer, MessageId, (IntPtr)keys.Length, IntPtr.Zero)) return 4;
                var watch = new Thread(() => {
                    Console.ReadLine();
                    control.BeginInvoke((Action)Application.ExitThread);
                });
                watch.IsBackground = true;
                watch.Start();
                Application.Run();
            } finally { UnhookWindowsHookEx(hook); }
        }
        return 0;
    }
}
