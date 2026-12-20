using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace ChonkyFish;

// One ConPTY per tab. Its synchronous pipes must drain on separate threads,
// including while ClosePseudoConsole is waiting for the final output.
internal sealed class PseudoTerminal : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Startup
    {
        public int Size;
        public nint Reserved, Desktop, Title;
        public int X, Y, Width, Height, Cols, Rows, Fill, Flags;
        public short Show, ReservedCount;
        public nint ReservedBytes, StdIn, StdOut, StdErr, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Child { public nint Process, Thread; public int Id, ThreadId; }

    [DllImport("kernel32.dll")]
    private static extern int CreatePseudoConsole(int size, SafePipeHandle input, SafePipeHandle output, uint flags, out nint console);
    [DllImport("kernel32.dll")]
    private static extern int ResizePseudoConsole(nint console, int size);
    [DllImport("kernel32.dll")]
    private static extern void ClosePseudoConsole(nint console);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(nint list, int count, int flags, ref nuint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(nint list, int flags, nuint attribute, nint value, nuint size, nint previous, nint length);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(nint list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool CreateProcessW(string application, StringBuilder command, nint processAttributes, nint threadAttributes,
        bool inherit, uint flags, string environment, string cwd, ref Startup startup, out Child process);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(SafeWaitHandle thread);
    [DllImport("kernel32.dll")]
    private static extern bool TerminateProcess(SafeProcessHandle process, uint code);

    private readonly AnonymousPipeServerStream input = new(PipeDirection.Out, HandleInheritability.None);
    private readonly AnonymousPipeServerStream output = new(PipeDirection.In, HandleInheritability.None);
    private readonly SafeFileHandle job = NativeProcess.CreateJob();
    private readonly Channel<byte[]> writes = Channel.CreateUnbounded<byte[]>(new() { SingleReader = true });
    private readonly int maxBytes;
    private readonly object gate = new();
    private nint handle;
    private int pending;
    private bool closed;
    public int ProcessId { get; }

    public PseudoTerminal(string directory, int size, int maxBytes, Func<string,Task> receive)
    {
        this.maxBytes = maxBytes;
        try
        {
            Marshal.ThrowExceptionForHR(CreatePseudoConsole(size, input.ClientSafePipeHandle, output.ClientSafePipeHandle, 0, out handle));
            var environment = NativeProcess.BaselineEnvironment();
            environment["TERM"] = "xterm-256color";
            environment["COLORTERM"] = "truecolor";
            environment["TERM_PROGRAM"] = "ChonkyFish";
            var process = Start(directory, string.Join('\0', environment.Select(e => e.Key + "=" + e.Value)) + "\0\0");
            ProcessId = process.Id;
            input.DisposeLocalCopyOfClientHandle();
            output.DisposeLocalCopyOfClientHandle();
            _ = Task.Run(WriteLoop);
            _ = Task.Run(() => ReadLoop(receive));
            _ = Watch(process);
        }
        catch
        {
            Dispose();
            input.Dispose();
            output.Dispose();
            throw;
        }
    }

    private Process Start(string directory, string environment)
    {
        const uint suspended = 4, unicode = 0x400, extended = 0x80000;
        const nuint consoleAttribute = 0x20016;
        var shell = Path.Join(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe");
        var command = new StringBuilder($"\"{shell}\" -NoLogo -NoProfile");
        // Keep a redirected parent stream (e.g. test runner) out of the PTY.
        const int useStdHandles = 0x100;
        var startup = new Startup { Size = Marshal.SizeOf<Startup>(), Flags = useStdHandles };
        nuint bytes = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref bytes);
        startup.Attributes = Marshal.AllocHGlobal(checked((int)bytes));
        bool ready = false;
        try
        {
            ready = InitializeProcThreadAttributeList(startup.Attributes, 1, 0, ref bytes);
            if (!ready || !UpdateProcThreadAttribute(startup.Attributes, 0, consoleAttribute, handle, (nuint)nint.Size, 0, 0) ||
                !CreateProcessW(shell, command, 0, 0, false, suspended | unicode | extended, environment, directory, ref startup, out var child))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            using var process = new SafeProcessHandle(child.Process, true);
            using var thread = new SafeWaitHandle(child.Thread, true);
            try
            {
                if (!NativeProcess.AssignProcessToJobObject(job, process) || ResumeThread(thread) == uint.MaxValue)
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                return Process.GetProcessById(child.Id);
            }
            catch { TerminateProcess(process, 1); throw; }
        }
        finally
        {
            if (ready) DeleteProcThreadAttributeList(startup.Attributes);
            Marshal.FreeHGlobal(startup.Attributes);
        }
    }

    private async Task Watch(Process child)
    {
        using (child)
        {
            try { await child.WaitForExitAsync().ConfigureAwait(false); }
            finally { Dispose(); }
        }
    }

    private async Task ReadLoop(Func<string,Task> receive)
    {
        var buffer = new byte[16384];
        try
        {
            while (output.Read(buffer) is int n && n > 0)
                await receive(Convert.ToBase64String(buffer, 0, n));
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException or TaskCanceledException) { }
        finally
        {
            output.Dispose();
            Dispose();
            await receive("");
        }
    }

    private async Task WriteLoop()
    {
        try
        {
            await foreach (var bytes in writes.Reader.ReadAllAsync())
            {
                input.Write(bytes);
                Interlocked.Add(ref pending, -bytes.Length);
            }
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException) { Dispose(); }
        finally { input.Dispose(); }
    }

    public bool Write(byte[] bytes)
    {
        if (bytes.Length == 0) return true;
        if (Interlocked.Add(ref pending, bytes.Length) <= maxBytes && writes.Writer.TryWrite(bytes)) return true;
        Interlocked.Add(ref pending, -bytes.Length);
        return false;
    }

    public void Resize(int size)
    {
        lock (gate)
        {
            if (!closed) Marshal.ThrowExceptionForHR(ResizePseudoConsole(handle, size));
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (closed) return;
            closed = true;
            writes.Writer.TryComplete();
            job.Dispose();
            if (handle != 0) _ = Task.Run(() => ClosePseudoConsole(handle));
        }
    }
}
