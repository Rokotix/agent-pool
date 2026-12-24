// The program that editors on Windows start instead of Claude Code (claudeCode.claudeProcessWrapper), so that messages from
// Telegram reach the chat that is open there. The extension starts it without a shell, so it has to be an .exe.
//
//   claude-in-editor.exe <claude.exe> <arguments...>
//
// A chat is started through route-wrapper.mjs, as claude-in-editor.txt says: the paths of Node, of that script and of the file
// that tells where the app listens, a line each. Anything else, or when something of that is missing, is started directly:
// Claude Code must start whatever became of Agent Pool. No byte of the chat passes through here.
//
// The Windows calls it makes are in win32-calls.cs. Built by scripts/build-windows-launcher.mjs with the compiler that is
// part of Windows, which knows C# 5.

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
    /// <summary>What a trial run of this program looks for on the error output. Never written when all is well.</summary>
    const string Complaint = "claude-in-editor: ";

    static int Main()
    {
        Win32.SetErrorMode(Win32.NoMessageBoxes);       // no message boxes, here and in what is started
        string rest = AfterProgram(Marshal.PtrToStringUni(Win32.GetCommandLineW()));
        if (rest.Length == 0) return CannotStart;
        int code;
        string line = (" " + rest + " ").Contains(Chat) ? ThroughNode(rest) : null;
        if (line != null && Run(line, out code)) return code;
        return Run(rest, out code) ? code : CannotStart;
    }

    static bool complained;

    /// <summary>
    /// Says on the error output that something is not as it should be. A trial run of this program fails on it.
    /// Once only: Main may start a second program, and one line about the same trouble is enough.
    /// </summary>
    static void Complain(string what)
    {
        if (complained) return;
        complained = true;
        try
        {
            Console.Error.WriteLine(Complaint + what);
            Console.Error.Flush();
        }
        catch (Exception)
        {
            // No error output to write to: the editor shows nothing either way, and the work goes on.
        }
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
        var info = new Win32.StartupInfo();
        info.Size = Marshal.SizeOf(typeof(Win32.StartupInfo));
        info.Flags = (int)Win32.UseStdHandles;
        info.Input = Inheritable(Win32.StdInput);
        info.Output = Inheritable(Win32.StdOutput);
        info.Error = Inheritable(Win32.StdError);
        IntPtr job = JobThatEndsWithUs();
        Win32.Started child;
        if (!Win32.CreateProcessW(null, new StringBuilder(line, 32768), IntPtr.Zero, IntPtr.Zero, true,
            Win32.SuspendedWithoutWindow, IntPtr.Zero, null, ref info, out child))
        {
            // Nothing was started, so the job is of no use. It is not closed on the way out below: closing it
            // is what ends the child.
            if (job != IntPtr.Zero) Win32.CloseHandle(job);
            return false;
        }
        TieToUs(job, child.Process);
        Win32.ResumeThread(child.Thread);
        // Only the child holds them now, so that the editor sees when it closes one.
        Win32.CloseHandle(info.Input);
        Win32.CloseHandle(info.Output);
        Win32.CloseHandle(info.Error);
        Win32.WaitForSingleObject(child.Process, Win32.Forever);
        Win32.GetExitCodeProcess(child.Process, out code);
        return true;
    }

    static IntPtr Inheritable(int which)
    {
        IntPtr handle = Win32.GetStdHandle(which);
        Win32.SetHandleInformation(handle, 1, 1);       // HANDLE_FLAG_INHERIT
        return handle;
    }

    /// <summary>
    /// The editor ends a chat by killing this program. Windows then ends the job, and the child with it. Zero when
    /// Windows would not make such a job: then the child outlives us, so it is said out loud rather than assumed.
    /// </summary>
    static IntPtr JobThatEndsWithUs()
    {
        IntPtr job = Win32.CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            Complain("Windows made no job object (" + Marshal.GetLastWin32Error() + ")");
            return IntPtr.Zero;
        }
        var limits = new Win32.ExtendedLimits();
        limits.Basic.LimitFlags = Win32.KillOnJobClose | Win32.SilentBreakawayOk;
        if (Win32.SetInformationJobObject(job, Win32.ExtendedLimitInformation, ref limits,
            (uint)Marshal.SizeOf(typeof(Win32.ExtendedLimits)))) return job;
        Complain("the job object would not take its limits (" + Marshal.GetLastWin32Error() + ")");
        Win32.CloseHandle(job);
        return IntPtr.Zero;
    }

    /// <summary>Puts the child in the job, so that it ends when this program does.</summary>
    static void TieToUs(IntPtr job, IntPtr process)
    {
        if (job == IntPtr.Zero) return;                 // already said why
        if (!Win32.AssignProcessToJobObject(job, process))
        {
            Complain("the agent is not tied to this program's life (" + Marshal.GetLastWin32Error()
                + "), so killing the editor's tab may leave it running");
        }
    }
}
