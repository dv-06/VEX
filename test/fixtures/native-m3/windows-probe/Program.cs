using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using Microsoft.Win32.SafeHandles;

internal static class Program
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const string Prefix = "vex.native-fixture.";
    private const int NodeLimit = 48;
    private static readonly string[] Required = { "record-test-marker", "session", "status" };

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("kernel32.dll")] private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(SafeProcessHandle handle, uint flags, StringBuilder path, ref uint size);
    [DllImport("kernel32.dll")]
    private static extern bool GetProcessTimes(SafeProcessHandle handle, out long start, out long exit, out long kernel, out long user);

    [DllImport("kernel32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ProcessIdToSessionId(uint pid, out uint session);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int GetFrameBounds(IntPtr window, int attribute, out Rect bounds, int size);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")]
    private static extern int GetCloaked(IntPtr window, int attribute, out uint cloaked, int size);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public int Size;
        public Rect Monitor, Work;
        public uint Flags;
    }

    private sealed record Bounds(int x, int y, int width, int height);
    private sealed record WindowScope(string hwnd, uint windowsSession, string monitor, Bounds bounds, Bounds display);

    // Boundary geometry is metadata only. It cannot certify rendered pixels,
    // absence of occlusion, or continuous ownership between the two samples.
    private static WindowScope ReadWindowScope(IntPtr window, uint pid)
    {
        const int ExtendedFrameBounds = 9, Cloaked = 14;
        CheckOwner(window, pid);
        if (!IsWindowVisible(window) || IsIconic(window) ||
            GetCloaked(window, Cloaked, out uint cloaked, sizeof(uint)) != 0 || cloaked != 0 ||
            !ProcessIdToSessionId(pid, out uint session) || session == 0)
            throw new Refusal("window_visibility");

        // DWM frame bounds use physical pixels. Query monitor geometry in
        // per-monitor-aware v2 on this thread only and restore the old context.
        var previousDpi = SetThreadDpiAwarenessContext(new IntPtr(-4));
        if (previousDpi == IntPtr.Zero) throw new Refusal("dpi_context");
        try
        {
            var monitor = MonitorFromWindow(window, 0);
            var info = new MonitorInfo { Size = Marshal.SizeOf<MonitorInfo>() };
            if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info) ||
                GetFrameBounds(window, ExtendedFrameBounds, out Rect frame, Marshal.SizeOf<Rect>()) != 0 ||
                frame.Right <= frame.Left || frame.Bottom <= frame.Top ||
                frame.Left < info.Monitor.Left || frame.Top < info.Monitor.Top ||
                frame.Right > info.Monitor.Right || frame.Bottom > info.Monitor.Bottom)
                throw new Refusal("window_geometry");
            CheckOwner(window, pid);
            return new WindowScope(window.ToInt64().ToString(), session, monitor.ToInt64().ToString(),
                new Bounds(frame.Left, frame.Top, checked(frame.Right - frame.Left), checked(frame.Bottom - frame.Top)),
                new Bounds(info.Monitor.Left, info.Monitor.Top, checked(info.Monitor.Right - info.Monitor.Left),
                    checked(info.Monitor.Bottom - info.Monitor.Top)));
        }
        finally
        {
            if (SetThreadDpiAwarenessContext(previousDpi) == IntPtr.Zero) throw new Refusal("dpi_restore");
        }
    }

    private sealed class Refusal(string reason) : Exception(reason);

    private static T Property<T>(AutomationElement node, AutomationProperty property)
    {
        if (node.GetCurrentPropertyValue(property, true) is not T value)
            throw new Refusal("property");
        return value;
    }

    private static long CreationTime(SafeProcessHandle process)
    {
        if (!GetProcessTimes(process, out long start, out _, out _, out _) || start <= 0)
            throw new Refusal("process");
        return start;
    }

    private static void CheckOwner(IntPtr window, uint pid)
    {
        if (window == IntPtr.Zero || GetForegroundWindow() != window ||
            GetWindowThreadProcessId(window, out uint actual) == 0 || actual != pid)
            throw new Refusal("foreground");
    }

    private static void CheckDeadline(Stopwatch timer)
    {
        if (timer.ElapsedMilliseconds >= 500) throw new Refusal("deadline");
    }

    private static Dictionary<string, AutomationElement> ReadTree(AutomationElement root, uint pid, Stopwatch timer)
    {
        var queue = new Queue<AutomationElement>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var found = new Dictionary<string, AutomationElement>(StringComparer.Ordinal);
        var walker = TreeWalker.RawViewWalker;
        queue.Enqueue(root);
        while (queue.Count > 0)
        {
            CheckDeadline(timer);
            var node = queue.Dequeue();
            if (Property<int>(node, AutomationElement.ProcessIdProperty) != pid)
                throw new Refusal("owner");
            var runtime = node.GetRuntimeId();
            if (runtime == null || runtime.Length == 0 || runtime.Length > 32 ||
                !seen.Add(string.Join(".", runtime)))
                throw new Refusal("tree");
            if (node.GetCurrentPropertyValue(AutomationElement.AutomationIdProperty, true) is string id &&
                Required.Any(name => id == Prefix + name) && !found.TryAdd(id, node))
                throw new Refusal("duplicate");
            for (var child = walker.GetFirstChild(node); child != null; child = walker.GetNextSibling(child))
            {
                if (seen.Count + queue.Count >= NodeLimit) throw new Refusal("tree_budget");
                CheckDeadline(timer);
                queue.Enqueue(child);
            }
        }
        if (found.Count != Required.Length) throw new Refusal("missing_target");
        return found;
    }

    private static void CheckButton(AutomationElement button)
    {
        if (Property<string>(button, AutomationElement.NameProperty) != "Record test marker" ||
            Property<ControlType>(button, AutomationElement.ControlTypeProperty) != ControlType.Button ||
            !Property<bool>(button, AutomationElement.IsEnabledProperty) ||
            Property<bool>(button, AutomationElement.IsOffscreenProperty))
            throw new Refusal("target");
    }

    private static string Text(AutomationElement text)
    {
        if (Property<ControlType>(text, AutomationElement.ControlTypeProperty) != ControlType.Text)
            throw new Refusal("baseline");
        return Property<string>(text, AutomationElement.NameProperty);
    }

    private static object Read(string expectedPath, string digest)
    {
        var timer = Stopwatch.StartNew();
        var window = GetForegroundWindow();
        if (window == IntPtr.Zero || GetWindowThreadProcessId(window, out uint pid) == 0 || pid == 0)
            throw new Refusal("foreground");
        using var process = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (process.IsInvalid) throw new Refusal("process");
        long creation = CreationTime(process);
        var imagePath = new StringBuilder(32768);
        uint length = (uint)imagePath.Capacity;
        if (!QueryFullProcessImageName(process, 0, imagePath, ref length) ||
            !StringComparer.OrdinalIgnoreCase.Equals(Path.GetFullPath(imagePath.ToString()), expectedPath))
            throw new Refusal("image_path");

        using var image = new FileStream(expectedPath, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (!StringComparer.OrdinalIgnoreCase.Equals(Convert.ToHexString(SHA256.HashData(image)), digest))
            throw new Refusal("file_digest");

        var windowScope = ReadWindowScope(window, pid);
        var root = AutomationElement.FromHandle(window);
        if (Property<string>(root, AutomationElement.AutomationIdProperty) != Prefix + "window" ||
            Property<ControlType>(root, AutomationElement.ControlTypeProperty) != ControlType.Window)
            throw new Refusal("window");

        var first = ReadTree(root, pid, timer);
        var button = first[Prefix + "record-test-marker"];
        CheckButton(button);
        string session = Text(first[Prefix + "session"]);
        string baseline = Text(first[Prefix + "status"]);
        var match = Regex.Match(baseline, @"\AReady · (marker-[a-f0-9]{24}) · 0\z");
        if (!Regex.IsMatch(session, @"\Asession-[a-f0-9-]{36}\z") || !match.Success)
            throw new Refusal("baseline");

        CheckOwner(window, pid);
        var currentRoot = AutomationElement.FromHandle(window);
        var second = ReadTree(currentRoot, pid, timer);
        if (!Automation.Compare(root, currentRoot) ||
            first.Any(pair => !Automation.Compare(pair.Value, second[pair.Key])) ||
            Text(second[Prefix + "session"]) != session || Text(second[Prefix + "status"]) != baseline)
            throw new Refusal("changed");
        CheckButton(second[Prefix + "record-test-marker"]);
        CheckOwner(window, pid);
        if (CreationTime(process) != creation) throw new Refusal("process");
        // Reopen by current PID to refuse a reused PID even while the old handle survives.
        using var currentProcess = OpenProcess(ProcessQueryLimitedInformation, false, pid);
        if (currentProcess.IsInvalid || CreationTime(currentProcess) != creation)
            throw new Refusal("process");
        if (ReadWindowScope(window, pid) != windowScope) throw new Refusal("window_scope_changed");
        CheckDeadline(timer);

        // File pinning alone cannot authenticate an already loaded image.
        return new {
            pid, creationFileTime = creation.ToString(), session, status = baseline,
            marker = match.Groups[1].Value, count = 0, matchCount = 1,
            diskImageMatched = true, loadedImageAttested = false, windowScope,
            elapsedUs = timer.ElapsedTicks * 1_000_000 / Stopwatch.Frequency,
        };
    }

    [MTAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 2 || !Path.IsPathFullyQualified(args[0]) ||
                !StringComparer.OrdinalIgnoreCase.Equals(Path.GetFileName(args[0]), "VexNativeTestFixture.exe") ||
                !Regex.IsMatch(args[1], @"\A[a-fA-F0-9]{64}\z"))
                throw new Refusal("arguments");
            Console.WriteLine(JsonSerializer.Serialize(Read(Path.GetFullPath(args[0]), args[1])));
            return 0;
        }
        catch (Refusal error)
        {
            Console.Error.WriteLine("Fixture evidence refused: " + error.Message);
            return 1;
        }
        catch (Exception)
        {
            Console.Error.WriteLine("Fixture evidence refused: provider");
            return 1;
        }
    }
}
