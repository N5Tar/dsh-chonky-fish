using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace ChonkyFish;

// Each Node host has its own job. Closing the job also covers a crashed WPF shell.
internal sealed class NativeProcess : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public nuint WorkingSetMin, WorkingSetMax;
        public uint ProcessLimit;
        public nuint Affinity;
        public uint Priority, Scheduling;
        public ulong ReadCount, WriteCount, OtherCount, ReadBytes, WriteBytes, OtherBytes;
        public nuint ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeFileHandle CreateJobObjectW(nint attributes, nint name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits limits, int length);
    [DllImport("kernel32.dll", SetLastError = true)]
    internal static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);

    internal static SortedDictionary<string,string> BaselineEnvironment()
    {
        var result = new SortedDictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in new[] {
            "SystemRoot", "WINDIR", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "PATH",
            "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "ComSpec", "USERNAME", "USERDOMAIN", "PATHEXT",
            "HOMEDRIVE", "HOMEPATH", "DSH_HOME", "CODEX_HOME", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"
        })
            if (Environment.GetEnvironmentVariable(name) is string value) result[name] = value;
        return result;
    }

    internal static SafeFileHandle CreateJob()
    {
        var job = CreateJobObjectW(0, 0);
        var limits = new JobLimits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!job.IsInvalid && SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf<JobLimits>())) return job;
        var error = new Win32Exception(Marshal.GetLastWin32Error());
        job.Dispose();
        throw error;
    }

    private readonly SafeFileHandle job;
    public Process Process { get; }

    public NativeProcess(string home, string entry, Dictionary<string, string>? extra = null)
    {
        var resources = Path.Join(AppContext.BaseDirectory, "resources");
        var utf8 = new UTF8Encoding(false, true);
        var start = new ProcessStartInfo(Path.Join(AppContext.BaseDirectory, "node.exe"))
        {
            WorkingDirectory = resources, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = utf8, StandardOutputEncoding = utf8
        };
        start.ArgumentList.Add(Path.Join(resources, entry));
        start.Environment.Clear();
        foreach (var pair in BaselineEnvironment()) start.Environment[pair.Key] = pair.Value;
        if (extra != null)
            foreach (var pair in extra) start.Environment[pair.Key] = pair.Value;
        start.Environment["CHONKYFISH_DESKTOP_HOME"] = home;
        start.Environment["CHONKYFISH_DESKTOP_PARENT"] = "1";

        job = CreateJob();
        try
        {
            Process = Process.Start(start) ?? throw new InvalidOperationException("无法启动桌面服务。");
            if (!AssignProcessToJobObject(job, Process.SafeHandle))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            // Never send CLI diagnostics or credentials to a window or a log file.
            _ = Process.StandardError.BaseStream.CopyToAsync(Stream.Null);
        }
        catch
        {
            if (Process != null)
            {
                try { Process.Kill(entireProcessTree: true); } catch (InvalidOperationException) { }
                Process.Dispose();
            }
            job.Dispose();
            throw;
        }
    }

    public void Dispose()
    {
        job.Dispose();
        Process.Dispose();
    }
}
