// The program that editors on Windows start instead of Claude Code (claudeCode.claudeProcessWrapper), so that messages from
// Telegram reach the chat that is open there. The extension starts it without a shell, so it has to be an .exe.
//
//   claude-in-editor.exe <claude.exe> <arguments...>
//
// A chat is started through route-wrapper.mjs, as claude-in-editor.txt says: the paths of Node, of that script and of the file
// that tells where the app listens, a line each. Anything else, or when something of that is missing, is started directly:
// Claude Code must start whatever became of Agent Pool. No byte of the chat passes through here.
//
// Built by scripts/build-windows-launcher.mjs with the compiler that is part of Windows, which knows C# 5.

using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

[assembly: AssemblyTitle("Agent Pool: Claude Code in the editor")]
[assembly: AssemblyProduct("Agent Pool")]
[assembly: AssemblyVersion("1.0.0.0")]

static class ClaudeInEditor
{
    const string Chat = " --input-format stream-json ";
    const int LongestLine = 32000;                      // Windows takes 32,767 characters
    const int CannotStart = 127;

    static int Main()
    {
        SetErrorMode(0x8003);                           // no message boxes, here and in what is started
        string rest = AfterProgram(Marshal.PtrToStringUni(GetCommandLineW()));
        if (rest.Length == 0) return CannotStart;
        int code;
        string line = (" " + rest + " ").Contains(Chat) ? ThroughNode(rest) : null;
        if (line != null && Run(line, out code)) return code;
        return Run(rest, out code) ? code : CannotStart;
    }

    /// <summary>The command line without its first word, exactly as it was written.</summary>
    static string AfterProgram(string line)
    {
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOfAny(new[] { ' ', '\t' });
        return end <= 0 ? "" : line.Substring(end).TrimStart(' ', '\t');
    }

    /// <summary>The command line that goes through route-wrapper.mjs, or null when it cannot.</summary>
    static string ThroughNode(string rest)
    {
        try
        {
            string own = Assembly.GetExecutingAssembly().Location;
            string[] paths = File.ReadAllLines(Path.ChangeExtension(own, ".txt"), Encoding.UTF8);
            if (paths.Length < 3 || !File.Exists(paths[0]) || !File.Exists(paths[1])) return null;
            string line = "\"" + paths[0] + "\" \"" + paths[1] + "\" \"" + paths[2] + "\" " + rest;
            return line.Length > LongestLine ? null : line;
        }
        catch (Exception)
        {
            return null;                                // not there, or not readable: without it
        }
    }

    /// <summary>Starts a program with our input and output, and waits for it. False when it does not start.</summary>
    static bool Run(string line, out int code)
    {
        code = 0;
        var info = new StartupInfo();
        info.Size = Marshal.SizeOf(typeof(StartupInfo));
        info.Flags = 0x100;                             // STARTF_USESTDHANDLES
        info.Input = Inheritable(-10);
        info.Output = Inheritable(-11);
        info.Error = Inheritable(-12);
        IntPtr job = JobThatEndsWithUs();
        Started child;
        const uint SuspendedWithoutWindow = 0x4 | 0x08000000;
        if (!CreateProcessW(null, new StringBuilder(line, 32768), IntPtr.Zero, IntPtr.Zero, true, SuspendedWithoutWindow,
            IntPtr.Zero, null, ref info, out child)) return false;
        AssignProcessToJobObject(job, child.Process);
        ResumeThread(child.Thread);
        // Only the child holds them now, so that the editor sees when it closes one.
        CloseHandle(info.Input);
        CloseHandle(info.Output);
        CloseHandle(info.Error);
        WaitForSingleObject(child.Process, 0xFFFFFFFF);
        GetExitCodeProcess(child.Process, out code);
        return true;
    }

    static IntPtr Inheritable(int which)
    {
        IntPtr handle = GetStdHandle(which);
        SetHandleInformation(handle, 1, 1);             // HANDLE_FLAG_INHERIT
        return handle;
    }

    /// <summary>The editor ends a chat by killing this program. Windows then ends the job, and the child with it.</summary>
    static IntPtr JobThatEndsWithUs()
    {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        var limits = new ExtendedLimits();
        // KILL_ON_JOB_CLOSE, and SILENT_BREAKAWAY_OK: what the child starts is its own business.
        limits.Basic.LimitFlags = 0x2000 | 0x1000;
        SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits)));
        return job;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public short ShowWindow, ReservedSize;
        public IntPtr ReservedData, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Started
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint LimitFlags;
        public UIntPtr SmallestSet, LargestSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll")]
    static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCommandLineW();
    [DllImport("kernel32.dll")]
    static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")]
    static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(string program, StringBuilder line, IntPtr processRights, IntPtr threadRights, bool inherit,
        uint flags, IntPtr environment, string folder, ref StartupInfo info, out Started child);
    [DllImport("kernel32.dll")]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")]
    static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr rights, string name);
    [DllImport("kernel32.dll")]
    static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll")]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
}
