// A program on Windows that is really a script: Windows does not run a file for its "#!" line, and the app starts
// cloudflared.exe and claude.exe by name. It starts what the .txt beside it says, the paths of Node and of the script a
// line each, with the arguments it got itself. Its input and output are those of the script, its exit code too, and
// killing it kills the script. For tests only: stand-in.mjs builds it, with src/windows/win32-calls.cs.

using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;

static class StandIn
{
    const int CannotStart = 127;

    static int Main()
    {
        Win32.SetErrorMode(Win32.NoMessageBoxes);
        string own = Assembly.GetExecutingAssembly().Location;
        string[] paths = File.ReadAllLines(Path.ChangeExtension(own, ".txt"), Encoding.UTF8);
        string line = "\"" + paths[0] + "\" \"" + paths[1] + "\" " + Arguments(Marshal.PtrToStringUni(Win32.GetCommandLineW()));
        return Run(line);
    }

    /// <summary>The command line without its first word, exactly as it was written.</summary>
    static string Arguments(string line)
    {
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        return end <= 0 ? "" : line.Substring(end).TrimStart(' ');
    }

    static int Run(string line)
    {
        var info = new Win32.StartupInfo();
        info.Size = Marshal.SizeOf(typeof(Win32.StartupInfo));
        info.Flags = (int)Win32.UseStdHandles;
        info.Input = Inheritable(Win32.StdInput);
        info.Output = Inheritable(Win32.StdOutput);
        info.Error = Inheritable(Win32.StdError);
        IntPtr job = Win32.CreateJobObjectW(IntPtr.Zero, null);
        var limits = new Win32.ExtendedLimits();
        limits.Basic.LimitFlags = Win32.KillOnJobClose;
        uint size = (uint)Marshal.SizeOf(typeof(Win32.ExtendedLimits));
        if (!Win32.SetInformationJobObject(job, Win32.ExtendedLimitInformation, ref limits, size)) return CannotStart;
        Win32.Started child;
        if (!Win32.CreateProcessW(null, new StringBuilder(line, 32768), IntPtr.Zero, IntPtr.Zero, true,
            Win32.SuspendedWithoutWindow, IntPtr.Zero, null, ref info, out child)) return CannotStart;
        // Not in the job, a killed stand-in would leave the script running. Suspended, it has done nothing yet.
        if (!Win32.AssignProcessToJobObject(job, child.Process))
        {
            TerminateProcess(child.Process, 1);
            return CannotStart;
        }
        Win32.ResumeThread(child.Thread);
        // Only the script holds them now, so that the app sees when it closes one.
        Win32.CloseHandle(info.Input);
        Win32.CloseHandle(info.Output);
        Win32.CloseHandle(info.Error);
        Win32.WaitForSingleObject(child.Process, Win32.Forever);
        int code;
        Win32.GetExitCodeProcess(child.Process, out code);
        return code;
    }

    [DllImport("kernel32.dll")]
    static extern bool TerminateProcess(IntPtr process, uint code);

    static IntPtr Inheritable(int which)
    {
        IntPtr handle = Win32.GetStdHandle(which);
        Win32.SetHandleInformation(handle, 1, 1);       // HANDLE_FLAG_INHERIT
        return handle;
    }
}
