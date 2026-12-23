// The Windows calls that claude-in-editor.cs makes, and the shapes they need. Nothing here decides anything.
//
// Built by scripts/build-windows-launcher.mjs together with claude-in-editor.cs, by the compiler that is part of
// Windows, which knows C# 5.

using System;
using System.Runtime.InteropServices;
using System.Text;

static class Win32
{
    public const int StdInput = -10, StdOutput = -11, StdError = -12;
    public const uint Forever = 0xFFFFFFFF;
    public const uint UseStdHandles = 0x100;
    public const uint SuspendedWithoutWindow = 0x4 | 0x08000000;    // CREATE_SUSPENDED | CREATE_NO_WINDOW
    public const uint NoMessageBoxes = 0x8003;
    public const int ExtendedLimitInformation = 9;
    // KILL_ON_JOB_CLOSE, and SILENT_BREAKAWAY_OK: what the child starts is its own business.
    public const uint KillOnJobClose = 0x2000, SilentBreakawayOk = 0x1000;

    [StructLayout(LayoutKind.Sequential)]
    public struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public short ShowWindow, ReservedSize;
        public IntPtr ReservedData, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct Started
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint LimitFlags;
        public UIntPtr SmallestSet, LargestSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll")]
    public static extern uint SetErrorMode(uint mode);
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetCommandLineW();
    [DllImport("kernel32.dll")]
    public static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll")]
    public static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CreateProcessW(string program, StringBuilder line, IntPtr processRights,
        IntPtr threadRights, bool inherit, uint flags, IntPtr environment, string folder, ref StartupInfo info,
        out Started child);
    [DllImport("kernel32.dll")]
    public static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    public static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll")]
    public static extern bool GetExitCodeProcess(IntPtr process, out int code);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateJobObjectW(IntPtr rights, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
}
